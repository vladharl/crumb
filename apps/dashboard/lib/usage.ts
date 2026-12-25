import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, usageCounters, workspaces, type Workspace } from "@crumb/db";
import { isCloud } from "./tier";
import { scopeOf, type AiScope } from "./ai/scope";
import { inTrial, workspacePlan, type Plan, type PlanFields } from "./entitlements";

// Per-workspace monthly usage metering + caps — the cost-control layer for
// the metered Cloud features. The metrics:
//   AI actions, one monthly allowance shared by all of them (aiCap). One action
//   is one thing a customer would name, however many model calls it takes:
//     "ai"           → what people and new requests start
//     "line_ai"      → Crumb Line, one per customer message it answers
//     "fix_ai"       → Fix with AI: 1 to try, FIX_ACTIONS in total for a draft
//     "agent_ai"     → the background reviewer, one per run
//     "autopilot_ai" → connected sources, one per ticket or call read
//     "signals_ai"   → topics and reviews, one per batch sent to a model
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

// Counted apart so billing can show where the operations went.
export const AI_METRICS = ["ai", "line_ai", "fix_ai", "agent_ai", "autopilot_ai", "signals_ai"] as const;
export type AiMetric = (typeof AI_METRICS)[number];
export type UsageMetric = AiMetric | "replay_bytes" | "usage_events";

// Per-plan monthly caps. 0 = the feature isn't on this plan (so a cap check
// fails closed). Tune as pricing evolves; env overrides below.
const AI_CAP_BY_PLAN: Record<Plan, number> = { free: 50, team: 2_000, growth: 10_000 };
export const TRIAL_AI_CAP = 300;
// A fix that ends in a tested draft. It takes 7 model calls or more, most with
// code to read. One that goes to a person instead counts 1.
export const FIX_ACTIONS = 20;
const REPLAY_MB_CAP_BY_PLAN: Record<Plan, number> = { free: 0, team: 0, growth: 5_120 }; // 5 GB
// Usage-event ingestion is the highest-volume metric. Generous monthly caps;
// self-host doesn't meter (see checkUsageEventsCap).
const USAGE_EVENTS_CAP_BY_PLAN: Record<Plan, number> = { free: 0, team: 500_000, growth: 2_000_000 };

function envInt(name: string): number | null {
  const v = parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(v) && v > 0 ? v : null;
}

// The AI cap for a workspace this month. Env CRUMB_AI_MONTHLY_CAP overrides
// the default of the paid plans.
// The startup and open-source program reuses the trial's end date
// (lib/programs), but promises Team: programGrant tells the two apart.
export function aiCap(ws: PlanFields & Pick<Workspace, "programGrant">): number {
  if (!isCloud()) return 0;
  const plan = workspacePlan(ws);
  if (inTrial(ws) && !ws.programGrant) return TRIAL_AI_CAP;
  return (plan === "free" ? null : envInt("CRUMB_AI_MONTHLY_CAP")) ?? AI_CAP_BY_PLAN[plan];
}

// Background AI stops at this share of the allowance, so a backlog of reviews,
// synced tickets or customers' chats can't use up the drafts and Ask people
// start themselves.
const BACKGROUND_AI_SHARE = 0.8;

// How far the shared total may go for work nobody on the team started.
const backgroundCap = (cap: number) => Math.floor(cap * BACKGROUND_AI_SHARE);
// Started by the team, unless the caller says otherwise.
const isBackground = (metric: AiMetric) => metric !== "ai" && metric !== "fix_ai";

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

type AiWorkspace = PlanFields & Pick<Workspace, "id">;

export type TakeAi = {
  // What to count it as. Default "ai".
  metric?: AiMetric;
  // Nobody on the team started it: it stops at BACKGROUND_AI_SHARE. The
  // default follows the metric.
  background?: boolean;
  // Up to this many. 0 takes nothing: a step of something that was counted
  // already, so it runs even when that was the month's last action.
  n?: number;
  // Refuse unless this many are left. Default 1, or 0 when n is 0. A step whose
  // caller can't tell if the first one was counted passes 1.
  need?: number;
};
export type AiGrant = { ok: boolean; granted: number; scope: AiScope };

// Takes up to `n` actions if the month's total across every AI metric leaves
// room, and says how many it took. The lock (one per workspace, held for these
// two statements) makes the check and the count one step, so parallel calls of
// different kinds can't both slip past the cap. Counted BEFORE the model call,
// so a crash or a failed call still counts: we bound spend, and an attempted
// call costs too.
//
// Takes nothing when the workspace turned AI off (workspaces.ai_disabled).
// This is the one gate every AI call passes, so the off switch holds even
// where a page still offers an AI button. `scope` goes to runAiScoped around
// the model calls: whose they are and where they may go (lib/ai/scope).
export async function takeAi(ws: AiWorkspace, { metric = "ai", background = isBackground(metric), n = 1, need = n > 0 ? 1 : 0 }: TakeAi = {}): Promise<AiGrant> {
  const none = { ok: false, granted: 0, scope: {} };
  if (n < 0 || !isCloud()) return none;
  const period = currentPeriod();
  return db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`ai-usage:${ws.id}`}, 0))`);
    // Read here, like the switches below, so a caller can't forget to pass it.
    const [w] = await tx.select({
      grant: workspaces.programGrant, off: workspaces.aiDisabled, noFallback: workspaces.aiFallbackDisabled, unlimited: workspaces.unlimitedUsage,
    }).from(workspaces).where(eq(workspaces.id, ws.id)).limit(1);
    if (!w || w.off) return none;
    const full = aiCap({ ...ws, programGrant: w.grant });
    if (full <= 0) return none;
    const [row] = await tx.select({ used: sql<string>`coalesce(sum(${usageCounters.count}), 0)` }).from(usageCounters)
      .where(and(eq(usageCounters.workspaceId, ws.id), eq(usageCounters.period, period), inArray(usageCounters.metric, [...AI_METRICS])));
    const room = w.unlimited ? Infinity : Math.max(0, (background ? backgroundCap(full) : full) - Number(row?.used ?? 0));
    if (room < need) return none;
    const granted = Math.min(n, room);
    if (granted > 0) {
      await tx.insert(usageCounters).values({ workspaceId: ws.id, metric, period, count: granted })
        .onConflictDoUpdate({
          target: [usageCounters.workspaceId, usageCounters.metric, usageCounters.period],
          set: { count: sql`${usageCounters.count} + ${granted}`, updatedAt: new Date() },
        });
    }
    return { ok: true, granted, scope: scopeOf({ id: ws.id, aiFallbackDisabled: w.noFallback }) };
  });
}

// One action that a person or a new request starts.
export async function consumeAi(ws: AiWorkspace): Promise<AiGrant> {
  return takeAi(ws);
}

export async function consumeAiMetric(ws: AiWorkspace, metric: AiMetric): Promise<AiGrant> {
  return takeAi(ws, { metric });
}

// Up to `n` actions at once: returns how many were granted (0..n).
export async function consumeAiUnits(ws: AiWorkspace, metric: AiMetric, n: number): Promise<number> {
  return (await takeAi(ws, { metric, n })).granted;
}

// A voice note is one action, whether or not it is sent: filling in the form
// counts it and leaves a credit, and the request it becomes uses the credit
// up. So a client that only claims to send a voice note gets nothing free.
const VOICE_CREDIT = "voice_credit";

export async function addVoiceCredit(workspaceId: string): Promise<void> {
  await db.insert(usageCounters).values({ workspaceId, metric: VOICE_CREDIT, period: currentPeriod(), count: 1 })
    .onConflictDoUpdate({
      target: [usageCounters.workspaceId, usageCounters.metric, usageCounters.period],
      set: { count: sql`${usageCounters.count} + 1`, updatedAt: new Date() },
    });
}

export async function useVoiceCredit(workspaceId: string): Promise<boolean> {
  const used = await db.update(usageCounters).set({ count: sql`${usageCounters.count} - 1` })
    .where(and(eq(usageCounters.workspaceId, workspaceId), eq(usageCounters.metric, VOICE_CREDIT), eq(usageCounters.period, currentPeriod()), sql`${usageCounters.count} > 0`))
    .returning({ count: usageCounters.count });
  return used.length > 0;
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
export async function getAiUsage(ws: PlanFields & Pick<Workspace, "id" | "unlimitedUsage" | "programGrant">): Promise<AiUsage | null> {
  const cap = aiCap(ws);
  if (cap <= 0 || ws.unlimitedUsage) return null;
  const [row] = await db
    .select({ used: sql<string>`coalesce(sum(${usageCounters.count}), 0)` })
    .from(usageCounters)
    .where(and(eq(usageCounters.workspaceId, ws.id), eq(usageCounters.period, currentPeriod()), inArray(usageCounters.metric, [...AI_METRICS])));
  const used = Number(row?.used ?? 0);
  return { used, cap, percent: usagePercent(used, cap), resetsAt: usageResetsAt() };
}

// cap null = no limit (workspaces.unlimited_usage).
// parts: what an AI total is made of.
export type UsageLine = {
  metric: "ai" | "replay_bytes" | "usage_events"; used: number; cap: number | null;
  parts?: Array<{ metric: AiMetric; used: number }>;
};

// Current-month consumption vs cap for every metered metric the workspace's
// plan actually includes (cap > 0). For the billing page's "this month" view:
// free yields ai; team yields ai + usage_events; growth
// adds replay_bytes. The "ai" line is the total of every AI metric, with its parts.
// Caps reflect any env overrides via the *Cap() helpers.
export async function getUsageSummary(
  ws: PlanFields & Pick<Workspace, "id" | "unlimitedUsage" | "programGrant">,
): Promise<UsageLine[]> {
  const rows = await db
    .select({ metric: usageCounters.metric, count: usageCounters.count })
    .from(usageCounters)
    .where(and(eq(usageCounters.workspaceId, ws.id), eq(usageCounters.period, currentPeriod())));
  const used = new Map(rows.map(r => [r.metric, r.count]));
  const line = (metric: UsageLine["metric"], cap: number, n = used.get(metric) ?? 0): UsageLine[] =>
    cap > 0 ? [{ metric, used: n, cap: ws.unlimitedUsage ? null : cap }] : [];
  const parts = AI_METRICS.map(metric => ({ metric, used: used.get(metric) ?? 0 }));
  return [
    ...line("ai", aiCap(ws), parts.reduce((sum, p) => sum + p.used, 0)).map(l => ({ ...l, parts })),
    ...line("replay_bytes", replayBytesCap(ws)),
    ...line("usage_events", usageEventsCap(ws)),
  ];
}
