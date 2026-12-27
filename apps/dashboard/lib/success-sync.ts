import "server-only";
import { isDemo } from "@/lib/demo";
import { and, eq, notInArray, or, sql } from "drizzle-orm";
import { db, accounts, accountUsers, items, workspaces, type AccountSuccess, type SuccessConfig, type Workspace } from "@crumb/db";
import { integrationsAllowed } from "@/lib/entitlements";
import { buildMatchIndex, matchAccount } from "@/lib/account-match";
import { GainsightAuthError, companyToSuccess, listCompanies, postTimeline, type GsConfig } from "@/lib/integrations/gainsight";
import { log } from "@/lib/log";

// Customer success context on accounts. Gainsight: each company is matched to
// a Crumb account by name and its health, renewal and risk land on
// accounts.success.gainsight. A renewal date fills accounts.renewal_date only
// when the CRM left it empty. Runs hourly from crm-sync.

const STATUS_WORDS: Record<string, string> = {
  open: "Open", review: "In review", planned: "Planned", progress: "In progress",
  shipped: "Shipped", declined: "Won't ship", deferred: "Set aside", duplicate: "Merged", resolved: "Resolved",
};

export type GainsightSyncResult = { ok: true; companies: number; matched: number } | { ok: false; error: string };

async function saveGainsight(wsId: string, patch: Partial<GsConfig>): Promise<void> {
  await db.update(workspaces).set({
    success: sql`jsonb_set(coalesce(${workspaces.success}, '{}'::jsonb), '{gainsight}', coalesce(${workspaces.success}->'gainsight', '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb)`,
  }).where(eq(workspaces.id, wsId));
}

// Pure: companies → the Gainsight block per matched account. Two companies on
// one name match nothing (matchAccount needs a single account).
export function gainsightByAccount(
  cfg: Pick<GsConfig, "healthField" | "renewalField" | "riskField">,
  companies: Array<Record<string, unknown>>,
  index: ReturnType<typeof buildMatchIndex>,
  now = new Date(),
): Map<string, NonNullable<AccountSuccess["gainsight"]>> {
  const out = new Map<string, NonNullable<AccountSuccess["gainsight"]>>();
  for (const c of companies) {
    if (!c.Gsid) continue;
    const m = matchAccount(index, { name: typeof c.Name === "string" ? c.Name : null });
    if (m) out.set(m.accountId, companyToSuccess(cfg, c, now));
  }
  return out;
}

// Never rejects.
export async function syncGainsight(ws: Workspace): Promise<GainsightSyncResult> {
  const cfg = (ws.success as SuccessConfig | null)?.gainsight;
  if (!cfg || cfg.brokenAt) return { ok: false, error: "not_connected" };
  if (!integrationsAllowed(ws)) return { ok: false, error: "plan_required" };
  try {
    const companies = await listCompanies(cfg);
    const [accountRows, people] = await Promise.all([
      db.select({ id: accounts.id, name: accounts.name }).from(accounts).where(eq(accounts.workspaceId, ws.id)),
      db.select({ accountId: accountUsers.accountId, email: accountUsers.email }).from(accountUsers).where(eq(accountUsers.workspaceId, ws.id)),
    ]);
    const values = gainsightByAccount(cfg, companies, buildMatchIndex(accountRows, people));
    for (const [id, g] of values) {
      await db.update(accounts).set({
        success: sql`coalesce(${accounts.success}, '{}'::jsonb) || jsonb_build_object('gainsight', ${JSON.stringify(g)}::jsonb)`,
        ...(g.renewal ? { renewalDate: sql`coalesce(${accounts.renewalDate}, ${g.renewal}::timestamptz)` } : {}),
      }).where(eq(accounts.id, id));
    }
    // A company that no longer matches stops showing.
    const keep = [...values.keys()];
    await db.update(accounts).set({ success: sql`${accounts.success} - 'gainsight'` }).where(and(
      eq(accounts.workspaceId, ws.id),
      sql`${accounts.success} ? 'gainsight'`,
      keep.length ? notInArray(accounts.id, keep) : undefined,
    ));
    await saveGainsight(ws.id, { syncedAt: new Date().toISOString(), matched: values.size, failedAt: null });
    log.info("gainsight sync ran", { scope: "crumb/gainsight", workspaceId: ws.id, companies: companies.length, matched: values.size });
    return { ok: true, companies: companies.length, matched: values.size };
  } catch (err) {
    if (err instanceof GainsightAuthError) {
      await saveGainsight(ws.id, { brokenAt: new Date().toISOString() });
      return { ok: false, error: "auth" };
    }
    log.warn("gainsight sync failed", { scope: "crumb/gainsight", workspaceId: ws.id, err });
    // Shown on Connections until a sync works again. The first failure in a row, so it says since when.
    if (!cfg.failedAt) await saveGainsight(ws.id, { failedAt: new Date().toISOString() }).catch(() => {});
    return { ok: false, error: "failed" };
  }
}

export async function sweepGainsight(): Promise<Array<{ workspace: string } & GainsightSyncResult>> {
  const rows = await db.select().from(workspaces).where(sql`${workspaces.success}->'gainsight' is not null`);
  const out: Array<{ workspace: string } & GainsightSyncResult> = [];
  for (const ws of rows) if (!isDemo(ws)) out.push({ workspace: ws.slug, ...(await syncGainsight(ws)) });
  return out;
}

// A request changed status: add a Timeline entry on each asking account's
// Gainsight company, so the CSM sees it next to their own notes. Merged
// duplicates count as askers. Fire-and-forget; never rejects.
export async function pushGainsightStatus(workspaceId: string, itemId: string, status: string): Promise<void> {
  try {
    const [ws] = await db.select({ success: workspaces.success }).from(workspaces).where(eq(workspaces.id, workspaceId));
    const cfg = ws?.success?.gainsight;
    if (!cfg || cfg.brokenAt || !cfg.activityType || !cfg.author) return;
    const [item] = await db.select({ shortId: items.shortId, title: items.title }).from(items).where(eq(items.id, itemId));
    if (!item) return;
    const askers = await db.selectDistinct({ success: accounts.success })
      .from(items).innerJoin(accounts, eq(accounts.id, items.accountId))
      .where(and(eq(items.workspaceId, workspaceId), or(eq(items.id, itemId), eq(items.mergedIntoId, itemId))));
    const companies = [...new Set(askers.map(a => a.success?.gainsight?.companyId).filter((c): c is string => !!c))];
    if (!companies.length) return;
    const at = new Date();
    const label = STATUS_WORDS[status] ?? status;
    const r = await postTimeline(cfg, companies.map(companyId => ({
      externalId: `crumb-${item.shortId}-${status}-${at.getTime()}-${companyId}`.slice(0, 255),
      companyId,
      subject: `${item.shortId} ${label}: ${item.title}`,
      notes: `Crumb moved "${item.title}" (${item.shortId}) to ${label}. This account asked for it.`,
      at,
    })));
    if (r.failed) log.warn("gainsight timeline: some entries failed", { scope: "crumb/gainsight", workspaceId, ...r });
  } catch (err) {
    if (err instanceof GainsightAuthError) await saveGainsight(workspaceId, { brokenAt: new Date().toISOString() });
    else log.warn("gainsight timeline failed", { scope: "crumb/gainsight", workspaceId, err });
  }
}
