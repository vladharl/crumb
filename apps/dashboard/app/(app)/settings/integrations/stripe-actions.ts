"use server";

import { connectFailed } from "@/lib/integrations/connect-log";
import { may, type Permission } from "@/lib/permissions";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db, accounts, billingCustomers, workspaces } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { integrationsAllowed } from "@/lib/entitlements";
import { seal } from "@/lib/crypto-at-rest";
import { auditAs } from "@/lib/audit-server";
import { isDemo } from "@/lib/demo";
import { checkStripeKey, StripeKeyError } from "@/lib/integrations/billing/stripe";
import { applyStripeArr, billingSyncState, syncStripeArr, type BillingSyncError } from "@/lib/integrations/billing/sync";
import { log } from "@/lib/log";

// Stripe for ARR (Settings > Connections). Connect and disconnect are admin
// only; Sync now and the "Not matched" links are admin or PM, like the CRM
// cards and the ARR pill. Errors are codes StripeCard.tsx words.
export type StripeResult = { ok: true } | { ok: false; error: string };

const KEY_RE = /^(rk|sk)_(live|test)_[A-Za-z0-9]{10,}$/;

async function session(perm: Permission, needsPlan = true) {
  const { workspace, user } = await getActiveSession();
  if (!may(user, perm)) return { ok: false as const, error: "forbidden" };
  if (isDemo(workspace)) return { ok: false as const, error: "demo_read_only" };
  if (needsPlan && !integrationsAllowed(workspace)) return { ok: false as const, error: "plan_required" };
  return { ok: true as const, workspace, user };
}

export async function connectStripe(rawKey: string): Promise<StripeResult> {
  const s = await session("connections.manage");
  if (!s.ok) return s;
  const key = (rawKey ?? "").trim();
  if (key.startsWith("pk_")) return { ok: false, error: "publishable_key" };
  if (!KEY_RE.test(key)) return { ok: false, error: "bad_key" };
  try {
    await checkStripeKey(key);
  } catch (err) {
    connectFailed("stripe", err instanceof StripeKeyError ? err.reason : "unreachable", { workspaceId: s.workspace.id, err });
    if (err instanceof StripeKeyError) return { ok: false, error: err.reason === "auth" ? "key_rejected" : "key_permission" };
    log.warn("stripe key check failed", { scope: "crumb/stripe", workspaceId: s.workspace.id, err });
    return { ok: false, error: "unreachable" };
  }
  const [ws] = await db.update(workspaces)
    .set({ billingStripeKey: seal(key), billingStripeConnectedAt: new Date(), billingStripeSyncedAt: null })
    .where(eq(workspaces.id, s.workspace.id))
    .returning();
  await auditAs(s.workspace.id, s.user, { action: "billing.connected", target: { type: "integration", label: `Stripe (…${key.slice(-4)})` } });
  if (ws) void syncStripeArr(ws); // never rejects; the card polls for the end
  revalidatePath("/settings", "layout");
  return { ok: true };
}

// Accounts keep the ARR Stripe gave them; it stops refreshing.
export async function disconnectStripe(): Promise<StripeResult> {
  const s = await session("connections.manage", false);
  if (!s.ok) return s;
  await db.update(workspaces)
    .set({ billingStripeKey: null, billingStripeConnectedAt: null, billingStripeSyncedAt: null })
    .where(eq(workspaces.id, s.workspace.id));
  await db.delete(billingCustomers).where(and(eq(billingCustomers.workspaceId, s.workspace.id), eq(billingCustomers.provider, "stripe")));
  await auditAs(s.workspace.id, s.user, { action: "billing.disconnected", target: { type: "integration", label: "Stripe" } });
  revalidatePath("/settings", "layout");
  return { ok: true };
}

export async function syncStripeNow(): Promise<StripeResult> {
  const s = await session("customers.edit");
  if (!s.ok) return s;
  if (!s.workspace.billingStripeKey) return { ok: false, error: "not_connected" };
  void syncStripeArr(s.workspace);
  return { ok: true };
}

export async function getStripeStatus(): Promise<{ running: boolean; lastError: BillingSyncError | null }> {
  const { workspace } = await getActiveSession({ demoReads: true });
  return billingSyncState(workspace.id);
}

// "Not matched" row → an existing account, a new account named after the
// customer, or out of the list. A hand-made link sticks across syncs.
export async function linkStripeCustomer(customerId: string, accountId: string | "new"): Promise<StripeResult> {
  const s = await session("customers.edit");
  if (!s.ok) return s;
  const [c] = await db.select().from(billingCustomers)
    .where(and(eq(billingCustomers.workspaceId, s.workspace.id), eq(billingCustomers.id, customerId))).limit(1);
  if (!c) return { ok: false, error: "not_found" };

  let target = accountId;
  if (accountId === "new") {
    const name = c.name?.trim() || c.email?.split("@")[1] || c.email || c.externalId;
    const [a] = await db.insert(accounts).values({ workspaceId: s.workspace.id, name }).returning({ id: accounts.id });
    target = a!.id;
  } else {
    const [a] = await db.select({ id: accounts.id }).from(accounts)
      .where(and(eq(accounts.workspaceId, s.workspace.id), eq(accounts.id, accountId))).limit(1);
    if (!a) return { ok: false, error: "not_found" };
  }
  await db.update(billingCustomers).set({ accountId: target, match: "manual", ignored: false }).where(eq(billingCustomers.id, c.id));
  await applyStripeArr(s.workspace.id);
  revalidatePath("/settings", "layout");
  revalidatePath("/accounts");
  return { ok: true };
}

export async function ignoreStripeCustomer(customerId: string): Promise<StripeResult> {
  const s = await session("customers.edit");
  if (!s.ok) return s;
  await db.update(billingCustomers).set({ ignored: true })
    .where(and(eq(billingCustomers.workspaceId, s.workspace.id), eq(billingCustomers.id, customerId)));
  revalidatePath("/settings", "layout");
  return { ok: true };
}
