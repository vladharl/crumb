import "server-only";
import { and, eq, notInArray, sql } from "drizzle-orm";
import { db, accounts, accountUsers, billingCustomers, workspaces, type Workspace } from "@crumb/db";
import { open } from "@/lib/crypto-at-rest";
import { integrationsAllowed } from "@/lib/entitlements";
import { buildMatchIndex, matchAccount } from "@/lib/account-match";
import { writeArr } from "@/lib/arr-sources";
import { syncFailed } from "@/lib/integrations/connect-log";
import { log } from "@/lib/log";
import { arrByCustomer, listBilledSubscriptions, StripeKeyError } from "./stripe";

// Stripe → billing_customers → accounts.arr_cents. The one path behind the
// first sync after connecting, Sync now, and the hourly crm-sync cron.
//   1. read every active and past-due subscription, one row per customer
//   2. keep a hand-made link; else match by email, domain, then name
//   3. ARR per account = the sum of its customers; accounts Stripe filled
//      before whose customers stopped paying drop to 0
// Manual and CRM ARR are never overwritten (lib/arr-sources.ts).

export type BillingSyncError = "plan_required" | "not_connected" | "key_rejected" | "key_permission" | "failed";
export type BillingSyncResult =
  | { ok: true; customers: number; matched: number; unmatched: number; changed: number }
  | { ok: false; error: BillingSyncError };

const g = globalThis as typeof globalThis & {
  __crumbBillingSync?: { running: Map<string, Promise<BillingSyncResult>>; last: Map<string, { error: BillingSyncError | null; at: Date }> };
};
const runs = (g.__crumbBillingSync ??= { running: new Map(), last: new Map() });

export function billingSyncState(workspaceId: string): { running: boolean; lastError: BillingSyncError | null } {
  return { running: runs.running.has(workspaceId), lastError: runs.last.get(workspaceId)?.error ?? null };
}

// A second call while a sync runs joins it. Never rejects.
export function syncStripeArr(workspace: Workspace): Promise<BillingSyncResult> {
  if (!integrationsAllowed(workspace)) return Promise.resolve({ ok: false, error: "plan_required" });
  if (!workspace.billingStripeKey) return Promise.resolve({ ok: false, error: "not_connected" });
  const inFlight = runs.running.get(workspace.id);
  if (inFlight) return inFlight;
  const run = sweep(workspace)
    .then((r) => {
      runs.last.set(workspace.id, { error: r.ok ? null : r.error, at: new Date() });
      return r;
    })
    .finally(() => runs.running.delete(workspace.id));
  runs.running.set(workspace.id, run);
  return run;
}

async function sweep(ws: Workspace): Promise<BillingSyncResult> {
  try {
    const key = open(ws.billingStripeKey!);
    if (!key) return { ok: false, error: "not_connected" };
    const customers = arrByCustomer(await listBilledSubscriptions(key));

    const [existing, accountRows, people] = await Promise.all([
      db.select({ externalId: billingCustomers.externalId, accountId: billingCustomers.accountId, match: billingCustomers.match })
        .from(billingCustomers)
        .where(and(eq(billingCustomers.workspaceId, ws.id), eq(billingCustomers.provider, "stripe"))),
      db.select({ id: accounts.id, name: accounts.name }).from(accounts).where(eq(accounts.workspaceId, ws.id)),
      db.select({ accountId: accountUsers.accountId, email: accountUsers.email }).from(accountUsers).where(eq(accountUsers.workspaceId, ws.id)),
    ]);
    const manual = new Map(existing.filter((e) => e.match === "manual" && e.accountId).map((e) => [e.externalId, e.accountId!]));
    const index = buildMatchIndex(accountRows, people);

    const now = new Date();
    const rows = customers.map((c) => {
      const linked = manual.get(c.externalId);
      const m = linked ? { accountId: linked, match: "manual" as const } : matchAccount(index, c);
      return {
        workspaceId: ws.id, provider: "stripe", externalId: c.externalId, name: c.name, email: c.email,
        arrCents: c.arrCents, currency: c.currency, accountId: m?.accountId ?? null, match: m?.match ?? null, syncedAt: now,
      };
    });

    for (let i = 0; i < rows.length; i += 500) {
      await db.insert(billingCustomers).values(rows.slice(i, i + 500)).onConflictDoUpdate({
        target: [billingCustomers.workspaceId, billingCustomers.provider, billingCustomers.externalId],
        set: {
          name: sql`excluded.name`, email: sql`excluded.email`, arrCents: sql`excluded.arr_cents`,
          currency: sql`excluded.currency`, accountId: sql`excluded.account_id`, match: sql`excluded.match`, syncedAt: now,
        },
      });
    }
    // Customers with nothing billed now keep their row (and a hand-made link)
    // but count for nothing.
    const seen = rows.map((r) => r.externalId);
    await db.update(billingCustomers).set({ arrCents: 0, syncedAt: now }).where(and(
      eq(billingCustomers.workspaceId, ws.id), eq(billingCustomers.provider, "stripe"),
      ...(seen.length ? [notInArray(billingCustomers.externalId, seen)] : []),
    ));

    const changed = await applyStripeArr(ws.id);
    await db.update(workspaces).set({ billingStripeSyncedAt: now }).where(eq(workspaces.id, ws.id));
    const matched = rows.filter((r) => r.accountId).length;
    log.info("stripe arr sync ran", { scope: "crumb/stripe", workspaceId: ws.id, customers: rows.length, matched, changed });
    return { ok: true, customers: rows.length, matched, unmatched: rows.length - matched, changed };
  } catch (err) {
    syncFailed("stripe", err instanceof StripeKeyError ? err.reason : "sync_failed", ws.id, err);
    if (err instanceof StripeKeyError) return { ok: false, error: err.reason === "auth" ? "key_rejected" : "key_permission" };
    log.error("stripe arr sync failed", { scope: "crumb/stripe", workspaceId: ws.id, err });
    return { ok: false, error: "failed" };
  }
}

// Sums billing_customers into account ARR. Also run after a person links or
// unlinks a customer by hand, so the account updates without a Stripe call.
export async function applyStripeArr(workspaceId: string): Promise<number> {
  const sums = await db
    .select({ accountId: billingCustomers.accountId, cents: sql<string>`SUM(${billingCustomers.arrCents})` })
    .from(billingCustomers)
    .where(and(eq(billingCustomers.workspaceId, workspaceId), eq(billingCustomers.provider, "stripe"), sql`${billingCustomers.accountId} IS NOT NULL`))
    .groupBy(billingCustomers.accountId);
  const values = new Map(sums.filter((s) => Number(s.cents) > 0).map((s) => [s.accountId!, Number(s.cents)]));
  return writeArr(workspaceId, "stripe", values, { clearMissing: true });
}
