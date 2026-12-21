import "server-only";
import { and, eq, notInArray, sql } from "drizzle-orm";
import { db, accounts, accountUsers, integrationConnections, type AccountSuccess, type Workspace } from "@crumb/db";
import { open } from "@/lib/crypto-at-rest";
import { integrationsAllowed } from "@/lib/entitlements";
import { buildMatchIndex, matchAccount, type MatchIndex } from "@/lib/account-match";
import { log } from "@/lib/log";
import { aggregate, pendoHost, pollEvents, type PollEvent } from "./pendo";
import { vendorFetch } from "./types";

// Account usage from Pendo, for a workspace that connected Pendo for poll
// answers. Same key. Per Pendo account over 30 days: distinct visitors,
// active days, events, last visit; and the mean NPS answer over 90 days.
// A Pendo account is matched to a Crumb account by its visitors' emails
// (most votes wins), else by the Pendo account id read as a name.
// Runs hourly from crm-sync.

const DAY = 24 * 60 * 60 * 1000;

export type PendoEventRow = { accountId?: string | null; visitorId?: string | null; day?: number | null; numEvents?: number | null };

type Usage = NonNullable<AccountSuccess["pendo"]>;

// Pure: event rows + NPS answers → usage per Crumb account.
export function pendoUsageByAccount(
  rows: PendoEventRow[],
  nps: PollEvent[],
  index: MatchIndex,
  now = new Date(),
): Map<string, Usage> {
  type Acc = { visitors: Set<string>; days: Set<number>; events: number; last: number; votes: Map<string, number> };
  const byPendo = new Map<string, Acc>();
  const get = (id: string) => {
    let a = byPendo.get(id);
    if (!a) byPendo.set(id, a = { visitors: new Set(), days: new Set(), events: 0, last: 0, votes: new Map() });
    return a;
  };
  for (const r of rows) {
    const id = (r.accountId ?? "").trim();
    if (!id) continue;
    const a = get(id);
    const v = (r.visitorId ?? "").trim();
    if (v) {
      a.visitors.add(v);
      const m = matchAccount(index, { email: v });
      if (m) a.votes.set(m.accountId, (a.votes.get(m.accountId) ?? 0) + 1);
    }
    if (typeof r.day === "number") { a.days.add(Math.floor(r.day / DAY)); a.last = Math.max(a.last, r.day); }
    a.events += typeof r.numEvents === "number" ? r.numEvents : 0;
  }
  const scores = new Map<string, number[]>();
  for (const e of nps) {
    const id = (e.accountId ?? "").trim();
    const n = typeof e.pollResponse === "number" ? e.pollResponse : Number(e.pollResponse);
    if (!id || !Number.isFinite(n) || n < 0 || n > 10) continue;
    scores.set(id, [...(scores.get(id) ?? []), n]);
    get(id);
  }

  const out = new Map<string, Usage>();
  for (const [pendoId, a] of byPendo) {
    const voted = [...a.votes].sort((x, y) => y[1] - x[1])[0]?.[0];
    const crumbId = voted ?? matchAccount(index, { name: pendoId })?.accountId;
    if (!crumbId || out.has(crumbId)) continue;
    const s = scores.get(pendoId);
    out.set(crumbId, {
      visitors30d: a.visitors.size,
      activeDays30d: a.days.size,
      events30d: a.events,
      lastVisit: a.last ? new Date(a.last).toISOString() : null,
      nps: s?.length ? Math.round((s.reduce((x, y) => x + y, 0) / s.length) * 10) / 10 : null,
      syncedAt: now.toISOString(),
    });
  }
  return out;
}

// Poll ids of NPS polls, from the guide list.
async function npsPollIds(key: string): Promise<Set<string>> {
  const resp = await vendorFetch(`${pendoHost(key)}/api/v1/guide`, { headers: { "x-pendo-integration-key": key } });
  const guides = (await resp.json()) as Array<{ polls?: Array<{ id?: string; attributes?: { type?: string } }> }>;
  const ids = new Set<string>();
  for (const g of guides ?? []) for (const p of g.polls ?? []) if (p.id && p.attributes?.type === "NPSRating") ids.add(p.id);
  return ids;
}

export type PendoUsageResult = { ok: true; accounts: number; matched: number } | { ok: false; error: string };

// Never rejects.
export async function syncPendoUsage(ws: Workspace): Promise<PendoUsageResult> {
  if (!integrationsAllowed(ws)) return { ok: false, error: "plan_required" };
  try {
    const [conn] = await db.select().from(integrationConnections).where(and(
      eq(integrationConnections.workspaceId, ws.id),
      eq(integrationConnections.provider, "pendo"),
      eq(integrationConnections.status, "active"),
    ));
    const key = conn?.accessToken ? open(conn.accessToken) : null;
    if (!key) return { ok: false, error: "not_connected" };

    const first = Date.now() - 30 * DAY;
    const [rows, npsIds, polls] = await Promise.all([
      aggregate<PendoEventRow>(key, [{ source: { events: null, timeSeries: { period: "dayRange", first, count: 30 } } }]),
      npsPollIds(key),
      pollEvents(key, Date.now() - 90 * DAY),
    ]);
    const nps = polls.filter(p => p.pollId && npsIds.has(p.pollId));

    const [accountRows, people] = await Promise.all([
      db.select({ id: accounts.id, name: accounts.name }).from(accounts).where(eq(accounts.workspaceId, ws.id)),
      db.select({ accountId: accountUsers.accountId, email: accountUsers.email }).from(accountUsers).where(eq(accountUsers.workspaceId, ws.id)),
    ]);
    const values = pendoUsageByAccount(rows, nps, buildMatchIndex(accountRows, people));
    for (const [id, u] of values) {
      await db.update(accounts).set({
        success: sql`coalesce(${accounts.success}, '{}'::jsonb) || jsonb_build_object('pendo', ${JSON.stringify(u)}::jsonb)`,
      }).where(eq(accounts.id, id));
    }
    const keep = [...values.keys()];
    await db.update(accounts).set({ success: sql`${accounts.success} - 'pendo'` }).where(and(
      eq(accounts.workspaceId, ws.id),
      sql`${accounts.success} ? 'pendo'`,
      keep.length ? notInArray(accounts.id, keep) : undefined,
    ));
    const pendoAccounts = new Set(rows.map(r => r.accountId).filter(Boolean)).size;
    log.info("pendo usage sync ran", { scope: "crumb/pendo", workspaceId: ws.id, accounts: pendoAccounts, matched: values.size });
    return { ok: true, accounts: pendoAccounts, matched: values.size };
  } catch (err) {
    log.warn("pendo usage sync failed", { scope: "crumb/pendo", workspaceId: ws.id, err });
    return { ok: false, error: "failed" };
  }
}
