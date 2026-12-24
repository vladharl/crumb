import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  db, signalAlertRules, signalAlerts, workspaces, workspaceUsers,
  type SignalAlertConfig, type SignalAlertRule, type Workspace,
} from "@crumb/db";
import { sendDigest } from "@/lib/email";
import type { DigestLine } from "@/lib/email/template";
import { originFromHeaders } from "@/lib/origin";
import { emitEvent } from "@/lib/webhooks";
import { postToChannel, dashboardBlocks } from "@/lib/slack/channels";
import { openNullable } from "@/lib/crypto-at-rest";
import { integrationsAllowed } from "@/lib/entitlements";
import { log } from "@/lib/log";
import { parseSignalScope, signalQuery } from "./scope";
import { scopeWhere } from "./query";
import { sourceLabel } from "./types";

// Spike alerts. Each cron run (every 5 minutes) checks every rule: how many
// signals (or negative ones) arrived in the last window, against what the 28
// days before predict at the same rate. A count far above that, by a Poisson
// test, fires the alert to email, Slack and webhooks. With topics, a rule can
// check each topic on its own. Counts need no AI, so self-host can alert on a
// whole slice; per-topic and negative checks use what Crumb AI read (Cloud),
// and fall back to star ratings for sentiment.

const BASELINE_DAYS = 28;

export const SENSITIVITY = {
  high:   { p: 1e-2, minCount: 3,  ratio: 1.5 },
  normal: { p: 1e-3, minCount: 5,  ratio: 2 },
  low:    { p: 1e-4, minCount: 10, ratio: 3 },
} as const;

/** P(X >= k) for X ~ Poisson(lambda), summed in log space so large counts don't overflow. */
export function poissonTail(k: number, lambda: number): number {
  if (k <= 0) return 1;
  if (lambda <= 0) return 0;
  // 1 - P(X <= k-1), from the lower terms when k is small next to lambda, else
  // the upper terms directly (they shrink fast once past the mean).
  const logPmf = (i: number) => -lambda + i * Math.log(lambda) - lgamma(i + 1);
  if (k <= lambda) {
    let s = 0;
    for (let i = 0; i < k; i++) s += Math.exp(logPmf(i));
    return Math.max(0, Math.min(1, 1 - s));
  }
  let s = 0;
  for (let i = k; i < k + 10_000; i++) {
    const t = Math.exp(logPmf(i));
    s += t;
    if (t < s * 1e-12) break;
  }
  return Math.min(1, s);
}

// Lanczos approximation of ln Γ(x), accurate to ~1e-13 for x > 0.
const G = [676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61503916999185,
  12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
export function lgamma(x: number): number {
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x);
  x -= 1;
  let a = 0.99999999999980993;
  const t = x + 7.5;
  for (let i = 0; i < 8; i++) a += G[i]! / (x + i + 1);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

export type SpikeCheck = { observed: number; expected: number; p: number; fires: boolean };

/** Pure: does `observed` in the window beat `baseline` over the baseline span, at this sensitivity? */
export function spikeTest(observed: number, baseline: number, windowHours: number, baselineHours: number, sensitivity: SignalAlertConfig["sensitivity"]): SpikeCheck {
  const s = SENSITIVITY[sensitivity];
  // A floor on the expected count: a topic with no history is "new", and one
  // signal in a quiet hour is not a spike.
  const expected = Math.max((baseline / baselineHours) * windowHours, 0.5);
  const p = poissonTail(observed, expected);
  return { observed, expected, p, fires: observed >= s.minCount && observed >= expected * s.ratio && p < s.p };
}

const NEG = sql`coalesce(s.sentiment, (s.rating - 3) / 2.0) <= -0.25`;

type Group = { topic_id: string | null; topic: string | null; n: number };

async function counts(wsId: string, cfg: SignalAlertConfig, from: Date, to: Date): Promise<Group[]> {
  const scope = { ...parseSignalScope(Object.fromEntries(new URLSearchParams(cfg.query))), t: "1y" as const, days: 3650 };
  const where = sql`${scopeWhere(wsId, scope)} AND s.occurred_at >= ${from.toISOString()}::timestamptz AND s.occurred_at < ${to.toISOString()}::timestamptz
    ${cfg.metric === "negative" ? sql`AND ${NEG}` : sql``}`;
  if (!cfg.perTopic) {
    const [r] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM signals s WHERE ${where}`);
    return [{ topic_id: null, topic: null, n: r?.n ?? 0 }];
  }
  return [...await db.execute<Group>(sql`
    SELECT s.topic_id, t.name AS topic, count(*)::int AS n FROM signals s JOIN signal_topics t ON t.id = s.topic_id
    WHERE ${where} AND t.status <> 'retired' GROUP BY 1, 2`)];
}

export type Fired = { ruleId: string; topicId: string | null; topic: string | null } & SpikeCheck;

/** Every group in a rule's slice that spikes now. Pure reads; nothing is sent. */
export async function checkRule(rule: Pick<SignalAlertRule, "id" | "workspaceId" | "config">, now = new Date()): Promise<Fired[]> {
  const cfg = rule.config;
  const winStart = new Date(now.getTime() - cfg.windowHours * 3_600_000);
  const baseStart = new Date(winStart.getTime() - BASELINE_DAYS * 86_400_000);
  const [cur, base] = await Promise.all([counts(rule.workspaceId, cfg, winStart, now), counts(rule.workspaceId, cfg, baseStart, winStart)]);
  const before = new Map(base.map(b => [b.topic_id, b.n]));
  return cur.map(c => ({ ruleId: rule.id, topicId: c.topic_id, topic: c.topic,
    ...spikeTest(c.n, before.get(c.topic_id) ?? 0, cfg.windowHours, BASELINE_DAYS * 24, cfg.sensitivity) }))
    .filter(f => f.fires);
}

// Quiet time after an alert for the same rule and topic: the window, at least
// 6 hours. A count twice the last alert's breaks through.
async function cooling(ruleId: string, topicId: string | null, observed: number, windowHours: number): Promise<boolean> {
  const [last] = await db.execute<{ observed: number }>(sql`
    SELECT observed FROM signal_alerts WHERE rule_id = ${ruleId} AND topic_id IS NOT DISTINCT FROM ${topicId}::uuid
      AND created_at >= now() - make_interval(hours => ${Math.max(6, windowHours)})
    ORDER BY created_at DESC LIMIT 1`);
  return !!last && observed < last.observed * 2;
}

const METRIC_TEXT = { volume: "signals", negative: "negative signals" } as const;
export const fmtExpected = (x: number) => (x < 10 ? x.toFixed(1) : String(Math.round(x)));
const clip = (s: string, n = 160) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** Record and send one alert. Returns its id. */
async function fire(ws: Workspace, rule: SignalAlertRule, f: Fired, now: Date): Promise<string> {
  const cfg = rule.config;
  const winStart = new Date(now.getTime() - cfg.windowHours * 3_600_000);
  const scope = { ...parseSignalScope(Object.fromEntries(new URLSearchParams(cfg.query))), t: "1y" as const, days: 3650, topic: f.topicId ?? parseSignalScope(Object.fromEntries(new URLSearchParams(cfg.query))).topic };
  const samples = await db.execute<{ id: string; body: string; title: string | null; kind: string; rating: number | null; gist: string | null; lang: string | null }>(sql`
    SELECT s.id, s.body, s.title, s.kind, s.rating, s.gist, s.lang FROM signals s
    WHERE ${scopeWhere(ws.id, scope)} AND s.occurred_at >= ${winStart.toISOString()}::timestamptz
      ${cfg.metric === "negative" ? sql`AND ${NEG}` : sql``}
    ORDER BY s.occurred_at DESC LIMIT 5`);
  const [alert] = await db.insert(signalAlerts).values({
    workspaceId: ws.id, ruleId: rule.id, ruleName: rule.name, topicId: f.topicId, topicName: f.topic,
    metric: cfg.metric, windowStart: winStart, windowEnd: now, observed: f.observed, expected: f.expected, p: f.p,
    sampleIds: samples.map(s => s.id),
  }).returning({ id: signalAlerts.id });
  const origin = originFromHeaders(new Headers());
  const where = f.topic ? `in ${f.topic}` : rule.name;
  const head = `${f.observed} ${METRIC_TEXT[cfg.metric]} ${where} in the last ${cfg.windowHours === 1 ? "hour" : `${cfg.windowHours} hours`}`;
  const sub = `About ${fmtExpected(f.expected)} is usual for that time.`;
  const link = origin ? `${origin}/signals${signalQuery({ ...scope, t: cfg.windowHours <= 24 ? "7d" : "30d", days: 7 }, {})}` : null;
  const lines: DigestLine[] = samples.map(s => ({
    shortId: "", title: clip(s.lang && s.lang !== "en" && s.gist ? `${s.body} (${s.gist})` : [s.title, s.body].filter(Boolean).join(": ")),
    detail: `${sourceLabel(s.kind)}${s.rating != null ? `, ${s.rating} stars` : ""}`,
  }));
  const delivered = { emails: 0, slack: false, webhook: false };

  if (cfg.recipients.length) {
    const people = await db.select({ email: workspaceUsers.email }).from(workspaceUsers)
      .where(and(eq(workspaceUsers.workspaceId, ws.id), isNull(workspaceUsers.deactivatedAt), inArray(workspaceUsers.id, cfg.recipients)));
    for (const p of people) {
      const ok = await sendDigest({
        to: p.email, subject: `Spike: ${head}`, workspaceName: ws.name, eyebrow: "Feedback alert", heading: head,
        sections: [{ heading: sub, total: lines.length, lines, noCount: true }],
        cta: link ? { label: "See this feedback", url: link } : null,
        footer: `You get this because you're on the alert "${rule.name}". An admin or PM can change it in Automation, Alerts.`,
      }).catch(() => false);
      if (ok) delivered.emails++;
    }
  }
  if (cfg.slack) {
    let token: string | null = null;
    try { token = integrationsAllowed(ws) ? openNullable(ws.slackBotToken) : null; } catch { token = null; }
    if (token) {
      const msg = dashboardBlocks({ title: `Spike: ${head}`, when: sub, sections: [{ heading: "Latest", total: lines.length, lines, noCount: true }], url: link });
      const r = await postToChannel(token, cfg.slack.id, msg);
      delivered.slack = r.ok;
      if (!r.ok) log.warn("signal alert slack post failed", { scope: "crumb/signals", ruleId: rule.id, error: r.error });
    }
  }
  if (cfg.webhook) {
    await emitEvent(ws.id, {
      type: "signal.spike", workspace: ws.slug, at: now.toISOString(),
      alert: { id: alert!.id, rule: rule.name, metric: cfg.metric, topic: f.topic, window_start: winStart.toISOString(), window_end: now.toISOString(),
        observed: f.observed, expected: Math.round(f.expected * 10) / 10, url: origin ? `${origin}/automation/alerts` : null },
    }).then(() => { delivered.webhook = true; }).catch(err => log.warn("signal alert webhook failed", { scope: "crumb/signals", ruleId: rule.id, err: String(err) }));
  }
  await db.update(signalAlerts).set({ delivered }).where(eq(signalAlerts.id, alert!.id));
  return alert!.id;
}

/** Check every enabled rule and send what fires. */
export async function runAlerts(now = new Date()): Promise<{ rules: number; fired: number }> {
  const rows = await db.select({ r: signalAlertRules, ws: workspaces }).from(signalAlertRules)
    .innerJoin(workspaces, eq(workspaces.id, signalAlertRules.workspaceId)).where(eq(signalAlertRules.enabled, true));
  let fired = 0;
  for (const { r, ws } of rows) {
    try {
      for (const f of await checkRule(r, now)) {
        if (await cooling(r.id, f.topicId, f.observed, r.config.windowHours)) continue;
        await fire(ws, r, f, now);
        fired++;
      }
      await db.update(signalAlertRules).set({ lastCheckedAt: now }).where(eq(signalAlertRules.id, r.id));
    } catch (err) {
      log.error("signal alert check failed", { scope: "crumb/signals", ruleId: r.id, err: String(err) });
    }
  }
  return { rules: rows.length, fired };
}
