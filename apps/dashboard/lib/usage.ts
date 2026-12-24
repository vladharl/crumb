import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db, usageCounters, workspaces, type Workspace } from "@crumb/db";
import { inTrial, workspacePlan, type Plan, type PlanFields } from "./entitlements";

// Per-workspace monthly usage metering + caps — the cost-control layer for
// the metered Cloud features. The metrics:
//   "ai"           → AI operations people and new requests start
//   "agent_ai", "autopilot_ai", "signals_ai" → background AI, each with its own
//                    allowance so it can't use up "ai"
//   "replay_bytes" → bytes of replay session data ingested
//   "usage_events" → count of product usage events ingested via crumb.track()
//
// Caps are per-plan, monthly, and reset automatically via the UTC "YYYY-MM"
// period key (no cron). They only bite on Cloud — self-host's plan is always
// "free" and the metered features never run there, so the cap checks are
// reached only when the feature is already entitled.
//
// workspaces.unlimited_usage lifts every monthly cap for one workspace. The
// checks below read it from the database, so a caller can't forget to pass it.
// Its use is counted all the same.

export type UsageMetric = "ai" | "agent_ai" | "autopilot_ai" | "signals_ai" | "replay_bytes" | "usage_events";

// Per-plan monthly caps. 0 = the feature isn't on this plan (so a cap check
// fails closed). Tune as pricing evolves; env overrides below.
const AI_CAP_BY_PLAN: Record<Plan, number> = { free: 0, team: 2_000, growth: 10_000 };
export const TRIAL_AI_CAP = 300;
const REPLAY_MB_CAP_BY_PLAN: Record<Plan, number> = { free: 0, team: 0, growth: 5_120 }; // 5 GB
// Usage-event ingestion is the highest-volume metric. Generous monthly caps;
// self-host doesn't meter (see checkUsageEventsCap).
const USAGE_EVENTS_CAP_BY_PLAN: Record<Plan, number> = { free: 0, team: 500_000, growth: 2_000_000 };

function envInt(name: string): number | null {
  const v = parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(v) && v > 0 ? v : null;
}

// The AI-ops cap for a workspace this month. Env CRUMB_AI_MONTHLY_CAP
// overrides the per-plan default (for any plan that already includes AI).
export function aiCap(ws: PlanFields): number {
  const base = AI_CAP_BY_PLAN[workspacePlan(ws)];
  if (base === 0) return 0;
  // Trial AI runs on shared in-house capacity, so it gets a smaller allowance.
  if (inTrial(ws)) return TRIAL_AI_CAP;
  return envInt("CRUMB_AI_MONTHLY_CAP") ?? base;
}

// Signals AI (phase 6): one unit per signal embedded and one per signal read
// for sentiment. Counted apart from "ai" so a store backlog can't use up the
// team's drafts and Ask. Env CRUMB_SIGNALS_AI_MONTHLY_CAP overrides.
const SIGNALS_AI_CAP_BY_PLAN: Record<Plan, number> = { free: 0, team: 50_000, growth: 250_000 };
export const TRIAL_SIGNALS_AI_CAP = 2_000;
export function signalsAiCap(ws: PlanFields): number {
  const base = SIGNALS_AI_CAP_BY_PLAN[workspacePlan(ws)];
  if (base === 0) return 0;
  if (inTrial(ws)) return TRIAL_SIGNALS_AI_CAP;
  return envInt("CRUMB_SIGNALS_AI_MONTHLY_CAP") ?? base;
}

// Replay byte cap for a workspace this month. Env CRUMB_REPLAY_MONTHLY_MB
// overrides the per-plan default (megabytes → bytes).
export function replayBytesCap(ws: PlanFields): number {
  const baseMb = REPLAY_MB_CAP_BY_PLAN[workspacePlan(ws)];
  if (baseMb === 0) return 0;
  const mb = envInt("CRUMB_REPLAY_MONTHLY_MB") ?? baseMb;
  return mb * 1024 * 1024;
}

// UTC month key, e.g. "2026-05".
export function currentPeriod(now: Date = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

// When this month's counters reset: the first instant of next UTC month, the
// moment currentPeriod() rolls over.
export function usageResetsAt(now: Date = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

// Whole percent of `cap` used, for the in-app banners. Floored so "80%" never
// shows early, capped at 100; no cap reads as used up.
export function usagePercent(used: number, cap: number): number {
  return cap > 0 ? Math.min(100, Math.floor((used / cap) * 100)) : 100;
}

export async function getUsage(workspaceId: string, metric: UsageMetric, period = currentPeriod()): Promise<number> {
  const [row] = await db
    .select({ count: usageCounters.count })
    .from(usageCounters)
    .where(and(
      eq(usageCounters.workspaceId, workspaceId),
      eq(usageCounters.metric, metric),
      eq(usageCounters.period, period),
    ))
    .limit(1);
  return row?.count ?? 0;
}

// Atomic upsert bump. Safe under concurrency (the metered features fire in
// parallel) because the increment happens in a single SQL statement.
export async function incrementUsage(
  workspaceId: string,
  metric: UsageMetric,
  by = 1,
  period = currentPeriod(),
): Promise<void> {
  if (by <= 0) return;
  await db
    .insert(usageCounters)
    .values({ workspaceId, metric, period, count: by })
    .onConflictDoUpdate({
      target: [usageCounters.workspaceId, usageCounters.metric, usageCounters.period],
      set: { count: sql`${usageCounters.count} + ${by}`, updatedAt: new Date() },
    });
}

export type CapCheck = { allowed: boolean; used: number; cap: number };

// Atomically consume one AI unit if under the monthly cap. The conditional
// upsert (`WHERE count < cap` on conflict) makes the check-and-increment a
// single statement, so concurrent requests can't both slip past the cap
// (no TOCTOU), and the unit is counted BEFORE the model call so a crash
// mid-call can't under-count. Returns whether a unit was consumed.
//
// Counting before the call means a failed inference still counts — correct
// for a *cost* ceiling (we bound spend; an attempted call costs money too).
export async function consumeAi(ws: Pick<Workspace, "id" | "planId" | "subscriptionStatus" | "trialEndsAt">): Promise<{ ok: boolean; cap: number; noFallback: boolean }> {
  return consumeAiMetric(ws, "ai", aiCap(ws));
}

// One unit of an AI metric ("ai", or Autopilot's "autopilot_ai"), atomically.
// Refused, with nothing counted, when the workspace turned AI off
// (workspaces.ai_disabled): this is the one gate every AI call passes, so the
// off switch holds even where a page still offers an AI button. noFallback
// carries workspaces.ai_fallback_disabled to runAiScoped (lib/ai/scope).
export async function consumeAiMetric(
  ws: Pick<Workspace, "id">,
  metric: string,
  cap: number,
): Promise<{ ok: boolean; cap: number; noFallback: boolean }> {
  if (cap <= 0) return { ok: false, cap, noFallback: false };
  const rows = (await db.execute(sql`
    with w as (
      select ai_fallback_disabled, unlimited_usage from workspaces where id = ${ws.id}::uuid and not ai_disabled
    )
    insert into usage_counters (workspace_id, metric, period, count)
    select ${ws.id}::uuid, ${metric}, ${currentPeriod()}, 1 from w
    on conflict (workspace_id, metric, period)
    do update set count = usage_counters.count + 1, updated_at = now()
    where usage_counters.count < ${cap} or (select unlimited_usage from w)
    returning count, (select ai_fallback_disabled from w) as no_fallback
  `)) as unknown as Array<{ count: number; no_fallback: boolean | null }>;
  return { ok: rows.length > 0, cap, noFallback: rows[0]?.no_fallback === true };
}

// Up to `n` units of an AI metric at once, atomically: returns how many were
// granted (0..n), never past the cap. Same ai_disabled rule as consumeAiMetric.
export async function consumeAiUnits(ws: Pick<Workspace, "id">, metric: string, cap: number, n: number): Promise<number> {
  if (cap <= 0 || n <= 0) return 0;
  const rows = (await db.execute(sql`
    with w as (select unlimited_usage from workspaces where id = ${ws.id}::uuid and not ai_disabled),
    cur as (select coalesce((select count from usage_counters where workspace_id = ${ws.id}::uuid and metric = ${metric} and period = ${currentPeriod()}), 0) as c),
    g as (select case when unlimited_usage then ${n}::int else least(${n}::int, greatest(0, ${cap}::int - (select c from cur))) end as n from w)
    insert into usage_counters (workspace_id, metric, period, count)
    select ${ws.id}::uuid, ${metric}, ${currentPeriod()}, g.n from g where g.n > 0
    on conflict (workspace_id, metric, period)
    do update set count = usage_counters.count + excluded.count, updated_at = now()
    where usage_counters.count + excluded.count <= ${cap} or (select unlimited_usage from w)
    returning (select n from g) as granted
  `)) as unknown as Array<{ granted: number }>;
  return Number(rows[0]?.granted ?? 0);
}

async function isUnlimited(workspaceId: string): Promise<boolean> {
  const [row] = await db.select({ on: workspaces.unlimitedUsage }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  return row?.on === true;
}

// "Is there budget for `addBytes` more replay data this month?"
export async function checkReplayBytesCap(
  ws: Pick<Workspace, "id" | "planId" | "subscriptionStatus" | "trialEndsAt">,
  addBytes: number,
): Promise<CapCheck> {
  const cap = replayBytesCap(ws);
  const used = await getUsage(ws.id, "replay_bytes");
  return { allowed: used + addBytes <= cap || (cap > 0 && await isUnlimited(ws.id)), used, cap };
}

// Monthly usage-event cap for a workspace. Env CRUMB_USAGE_EVENTS_MONTHLY_CAP
// overrides the per-plan default.
export function usageEventsCap(ws: PlanFields): number {
  const base = USAGE_EVENTS_CAP_BY_PLAN[workspacePlan(ws)];
  if (base === 0) return 0;
  return envInt("CRUMB_USAGE_EVENTS_MONTHLY_CAP") ?? base;
}

// "Is there budget for `addCount` more usage events this month?" Self-host
// (isUnmetered) never meters — ingestion is a capability there, not a paid
// metered feature — so it always has budget.
export async function checkUsageEventsCap(
  ws: Pick<Workspace, "id" | "planId" | "subscriptionStatus" | "trialEndsAt">,
  addCount: number,
  isUnmetered = false,
): Promise<CapCheck> {
  if (isUnmetered) return { allowed: true, used: 0, cap: Infinity };
  const cap = usageEventsCap(ws);
  const used = await getUsage(ws.id, "usage_events");
  return { allowed: used + addCount <= cap || (cap > 0 && await isUnlimited(ws.id)), used, cap };
}

export type AiUsage = { used: number; cap: number; percent: number; resetsAt: Date };

// This month's AI budget for the in-app banners (Ask, the inbox). Null when the
// plan has no AI or no limit, so there's nothing to warn about and no query runs.
export async function getAiUsage(ws: PlanFields & Pick<Workspace, "id" | "unlimitedUsage">): Promise<AiUsage | null> {
  const cap = aiCap(ws);
  if (cap <= 0 || ws.unlimitedUsage) return null;
  const used = await getUsage(ws.id, "ai");
  return { used, cap, percent: usagePercent(used, cap), resetsAt: usageResetsAt() };
}

// cap null = no limit (workspaces.unlimited_usage).
export type UsageLine = { metric: UsageMetric; used: number; cap: number | null };

// Current-month consumption vs cap for every metered metric the workspace's
// plan actually includes (cap > 0). For the billing page's "this month" view:
// free yields [] (no metered features); team yields ai + usage_events; growth
// adds replay_bytes. The background AI allowances show once they are used.
// Caps reflect any env overrides via the *Cap() helpers.
export async function getUsageSummary(
  ws: PlanFields & Pick<Workspace, "id" | "unlimitedUsage">,
): Promise<UsageLine[]> {
  const rows = await db
    .select({ metric: usageCounters.metric, count: usageCounters.count })
    .from(usageCounters)
    .where(and(eq(usageCounters.workspaceId, ws.id), eq(usageCounters.period, currentPeriod())));
  const used = new Map(rows.map(r => [r.metric, r.count]));
  const line = (metric: UsageMetric, cap: number, always: boolean): UsageLine[] => {
    const n = used.get(metric) ?? 0;
    return cap > 0 && (always || n > 0) ? [{ metric, used: n, cap: ws.unlimitedUsage ? null : cap }] : [];
  };
  return [
    ...line("ai", aiCap(ws), true),
    ...line("agent_ai", aiCap(ws), false),
    ...line("autopilot_ai", aiCap(ws), false),
    ...line("signals_ai", signalsAiCap(ws), false),
    ...line("replay_bytes", replayBytesCap(ws), true),
    ...line("usage_events", usageEventsCap(ws), true),
  ];
}
