import "server-only";
import { sql } from "drizzle-orm";
import { db, signalOutcomes } from "@crumb/db";
import { parseObjects } from "./parse";
import { accountIdsByName } from "./store";

// Topic impact on churn and conversion. For each topic: of the customers who
// raised it, how many churned (or converted) within N days after the first
// time they did, against customers who wrote in but never raised it. A
// customer is an account, or a person by email when the signal has no
// account. Outcomes come from an upload and from won and lost CRM deals
// (a lost renewal is churn, a won new deal is conversion).
// This is a correlation: a topic can sit beside churn without causing it.

export type Outcome = "churn" | "convert";
export const OUTCOME_LABEL: Record<Outcome, string> = { churn: "Churn", convert: "Conversion" };

// ── upload ───────────────────────────────────────────────

const pick = (o: Record<string, unknown>, keys: string[]) => {
  for (const [k, v] of Object.entries(o)) if (keys.includes(k.toLowerCase().replace(/[^a-z]/g, ""))) return typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";
  return "";
};

export function outcomeOf(v: string): Outcome | null {
  const s = v.trim().toLowerCase();
  if (/^(churn|churned|cancel|canceled|cancelled|lost|downgrade)/.test(s)) return "churn";
  if (/^(convert|converted|conversion|won|upgrade|upgraded|paid|purchase)/.test(s)) return "convert";
  return null;
}

export type OutcomeRow = { account: string | null; person: string | null; outcome: Outcome; at: Date; valueCents: number };

/** CSV or JSON: account or email, outcome (churned, converted...), date, optional value in dollars. */
export function parseOutcomes(text: string): { rows: OutcomeRow[]; skipped: number; error?: string } {
  const p = parseObjects(text);
  if ("error" in p) return { rows: [], skipped: 0, error: p.error };
  if (p.objects.length > 50_000) return { rows: [], skipped: 0, error: "Too many rows (max 50,000 per upload)." };
  const rows: OutcomeRow[] = [];
  let skipped = 0;
  for (const o of p.objects) {
    if (!o || typeof o !== "object") { skipped++; continue; }
    const account = pick(o, ["account", "accountname", "company", "customer", "organization"]) || null;
    const email = pick(o, ["email", "user", "useremail", "person"]).toLowerCase();
    const person = /^[^@\s]+@[^@\s]+$/.test(email) ? email.slice(0, 200) : null;
    const outcome = outcomeOf(pick(o, ["outcome", "event", "status", "type"]));
    const at = new Date(pick(o, ["date", "occurredat", "at", "churndate", "closedate", "when"]));
    const value = Number(pick(o, ["value", "amount", "arr", "mrr", "revenue"]).replace(/[$,\s]/g, "")) || 0;
    if ((!account && !person) || !outcome || Number.isNaN(at.getTime())) { skipped++; continue; }
    rows.push({ account: account?.slice(0, 200) ?? null, person, outcome, at, valueCents: Math.round(value * 100) });
  }
  if (!rows.length) return { rows, skipped, error: "No usable rows. Each row needs an account or email, an outcome (churned or converted) and a date." };
  return { rows, skipped };
}

export async function importOutcomes(wsId: string, rows: OutcomeRow[]): Promise<{ added: number; unmatched: number }> {
  const ids = await accountIdsByName(wsId, rows.map(r => r.account ?? "").filter(Boolean));
  let unmatched = 0;
  const values = rows.flatMap(r => {
    const accountId = r.account ? ids.get(r.account.toLowerCase()) ?? null : null;
    if (!accountId && !r.person) { unmatched++; return []; }
    const subject = accountId ? `a:${accountId}` : `p:${r.person}`;
    return [{ workspaceId: wsId, accountId, person: accountId ? null : r.person, outcome: r.outcome, occurredAt: r.at, valueCents: r.valueCents,
      dedupeKey: `${subject}|${r.outcome}|${r.at.toISOString().slice(0, 10)}` }];
  });
  let added = 0;
  for (let i = 0; i < values.length; i += 1000) {
    const res = await db.insert(signalOutcomes).values(values.slice(i, i + 1000)).onConflictDoNothing().returning({ id: signalOutcomes.id });
    added += res.length;
  }
  return { added, unmatched };
}

// ── statistics ───────────────────────────────────────────

/** Two-sided p for a difference in two proportions (pooled z test). */
export function twoProportionP(x1: number, n1: number, x2: number, n2: number): number {
  if (!n1 || !n2) return 1;
  const p = (x1 + x2) / (n1 + n2);
  const se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2));
  if (!se) return 1;
  const z = Math.abs(x1 / n1 - x2 / n2) / se;
  return erfc(z / Math.SQRT2);
}

// Complementary error function (Numerical Recipes erfcc), error below 1.2e-7.
export function erfc(x: number): number {
  const z = Math.abs(x), t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 +
    t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}

// ── report ───────────────────────────────────────────────

export type ImpactRow = {
  id: string; name: string;
  n: number; x: number;           // customers who raised the topic; of them, with the outcome
  baseN: number; baseX: number;   // customers who wrote in but never raised it
  rate: number; baseRate: number; lift: number | null; p: number;
  enough: boolean;                // big enough to read
  valueCents: number;             // outcome value (lost or won) among those who raised it
  arrCents: number;               // ARR of the accounts with the outcome (churn: what walked out)
};
export type ImpactReport = { outcome: Outcome; days: number; customers: number; withOutcome: number; outcomes: { uploaded: number; crm: number }; rows: ImpactRow[] };

const SIGNIFICANT = 0.05;
export const MIN_COHORT = 10, MIN_EVENTS = 3;

export async function impactReport(wsId: string, outcome: Outcome, days = 90, lookbackDays = 365, topicId?: string): Promise<ImpactReport> {
  const W = sql`make_interval(days => ${days})`;
  // The CRM's view of the same thing: a lost renewal is churn, a won new deal is a conversion.
  const crm = outcome === "churn" ? sql`o.stage_kind = 'lost' AND o.is_renewal` : sql`o.stage_kind = 'won' AND NOT o.is_renewal`;
  const rows = await db.execute<{ id: string; name: string; n: number; x: number; base_n: number; base_x: number; value: string; arr: string; tot_x: number }>(sql`
    WITH subj AS (
      SELECT CASE WHEN s.account_id IS NOT NULL THEN 'a:' || s.account_id ELSE 'p:' || lower(s.author) END AS k,
             coalesce(p.id, t.id) AS topic, s.occurred_at
      FROM signals s LEFT JOIN signal_topics t ON t.id = s.topic_id AND t.status <> 'retired' LEFT JOIN signal_topics p ON p.id = t.parent_id
      WHERE s.workspace_id = ${wsId} AND s.occurred_at >= now() - make_interval(days => ${lookbackDays})
        AND (s.account_id IS NOT NULL OR s.author ~ '^[^@[:space:]]+@[^@[:space:]]+$')),
    outc AS (
      SELECT CASE WHEN u.account_id IS NOT NULL THEN 'a:' || u.account_id ELSE 'p:' || u.person END AS k, u.occurred_at AS at, u.value_cents AS v
      FROM signal_outcomes u WHERE u.workspace_id = ${wsId} AND u.outcome = ${outcome}
      UNION ALL
      SELECT 'a:' || o.account_id, o.close_date, o.amount_cents FROM crm_opportunities o
      WHERE o.workspace_id = ${wsId} AND o.account_id IS NOT NULL AND o.close_date IS NOT NULL AND ${crm}),
    first_any AS (SELECT k, min(occurred_at) AS f FROM subj GROUP BY k),
    first_topic AS (SELECT k, topic, min(occurred_at) AS f FROM subj WHERE topic IS NOT NULL ${topicId ? sql`AND topic = ${topicId}::uuid` : sql``} GROUP BY k, topic),
    hit_any AS (SELECT a.k, EXISTS (SELECT 1 FROM outc WHERE outc.k = a.k AND outc.at > a.f AND outc.at <= a.f + ${W}) AS hit FROM first_any a),
    hit_topic AS (
      SELECT ft.k, ft.topic,
             (SELECT sum(v) FROM outc WHERE outc.k = ft.k AND outc.at > ft.f AND outc.at <= ft.f + ${W}) AS v
      FROM first_topic ft),
    per AS (SELECT topic, count(*)::int AS n, count(v)::int AS x, coalesce(sum(v), 0)::bigint AS value,
                   coalesce(sum(a.arr_cents) FILTER (WHERE v IS NOT NULL AND ht.k LIKE 'a:%'), 0)::bigint AS arr
            FROM hit_topic ht LEFT JOIN accounts a ON ht.k = 'a:' || a.id GROUP BY topic),
    tot AS (SELECT count(*)::int AS n, count(*) FILTER (WHERE hit)::int AS x FROM hit_any)
    SELECT t.id, t.name, per.n, per.x, per.value::text AS value, per.arr::text AS arr, tot.x AS tot_x,
           tot.n - per.n AS base_n,
           tot.x - (SELECT count(*)::int FROM hit_any h WHERE h.hit AND EXISTS (SELECT 1 FROM first_topic ft WHERE ft.k = h.k AND ft.topic = per.topic)) AS base_x
    FROM per JOIN signal_topics t ON t.id = per.topic CROSS JOIN tot`);
  const [tot] = await db.execute<{ customers: number; uploaded: number; crm: number }>(sql`
    SELECT
      (SELECT count(DISTINCT CASE WHEN s.account_id IS NOT NULL THEN 'a:' || s.account_id ELSE 'p:' || lower(s.author) END)::int FROM signals s
        WHERE s.workspace_id = ${wsId} AND s.occurred_at >= now() - make_interval(days => ${lookbackDays})
          AND (s.account_id IS NOT NULL OR s.author ~ '^[^@[:space:]]+@[^@[:space:]]+$')) AS customers,
      (SELECT count(*)::int FROM signal_outcomes u WHERE u.workspace_id = ${wsId} AND u.outcome = ${outcome}) AS uploaded,
      (SELECT count(*)::int FROM crm_opportunities o WHERE o.workspace_id = ${wsId} AND o.account_id IS NOT NULL AND o.close_date IS NOT NULL AND ${crm}) AS crm`);
  const out: ImpactRow[] = rows.map(r => {
    const rate = r.n ? r.x / r.n : 0, baseRate = r.base_n ? r.base_x / r.base_n : 0;
    const enough = r.n >= MIN_COHORT && r.base_n >= MIN_COHORT && r.x + r.base_x >= MIN_EVENTS;
    return {
      id: r.id, name: r.name, n: r.n, x: r.x, baseN: r.base_n, baseX: r.base_x, rate, baseRate,
      lift: baseRate > 0 ? rate / baseRate : null, p: twoProportionP(r.x, r.n, r.base_x, r.base_n), enough,
      valueCents: Number(r.value), arrCents: Number(r.arr),
    };
  }).sort((a, b) => Number(b.enough) - Number(a.enough) || (b.rate - b.baseRate) - (a.rate - a.baseRate));
  return {
    outcome, days, customers: tot?.customers ?? 0, withOutcome: rows[0]?.tot_x ?? 0,
    outcomes: { uploaded: tot?.uploaded ?? 0, crm: tot?.crm ?? 0 }, rows: out,
  };
}

export const isSignificant = (r: ImpactRow) => r.enough && r.p < SIGNIFICANT;
