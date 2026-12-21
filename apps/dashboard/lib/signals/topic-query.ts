import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@crumb/db";
import { splitPValue, SIGNIFICANT_AT, MIN_TOTAL } from "@/lib/insights/trends";
import type { SignalScope } from "./scope";
import { scopeWhere } from "./query";

// Reads for Signals > Topics. A signal's sentiment about its topic is the
// model's aspect sentiment for that topic when it has one, else the signal's
// overall sentiment, else its star rating mapped to -1..1.

const SENT = (topic: ReturnType<typeof sql>) => sql`coalesce(
  (SELECT (a->>'s')::float FROM jsonb_array_elements(coalesce(s.aspects, '[]'::jsonb)) a WHERE a->>'t' = ${topic}::text LIMIT 1),
  s.sentiment, (s.rating - 3) / 2.0)`;

export type TopicRow = {
  id: string; parentId: string | null; name: string; description: string | null; status: string; origin: string;
  cur: number; prev: number; sentiment: number | null; negative: number; p: number; significant: boolean;
  children: TopicRow[];
};

type Raw = { id: string; parent_id: string | null; name: string; description: string | null; status: string; origin: string;
  cur: number; prev: number; sent: number | null; neg: number };

export async function topicTable(ws: string, s: SignalScope): Promise<{ rows: TopicRow[]; unsorted: number; total: number; prevTotal: number }> {
  const cur = scopeWhere(ws, s, { skip: ["topic"] });
  const prev = scopeWhere(ws, s, { skip: ["topic"], window: { from: s.days * 2, to: s.days } });
  const raw = await db.execute<Raw>(sql`
    WITH c AS (
      -- Each row's sentiment is worked out once (it reads the aspects JSON).
      SELECT x.topic_id, count(*)::int AS n, avg(x.v)::float AS sent, count(*) FILTER (WHERE x.v < -0.25)::int AS neg
      FROM (SELECT s.topic_id, ${SENT(sql`s.topic_id`)} AS v FROM signals s WHERE ${cur} AND s.topic_id IS NOT NULL) x GROUP BY 1),
    p AS (SELECT s.topic_id, count(*)::int AS n FROM signals s WHERE ${prev} AND s.topic_id IS NOT NULL GROUP BY 1)
    SELECT t.id, t.parent_id, t.name, t.description, t.status, t.origin,
           coalesce(c.n, 0) AS cur, coalesce(p.n, 0) AS prev, c.sent, coalesce(c.neg, 0) AS neg
    FROM signal_topics t LEFT JOIN c ON c.topic_id = t.id LEFT JOIN p ON p.topic_id = t.id
    WHERE t.workspace_id = ${ws} AND t.status <> 'retired'`);
  const [tot] = await db.execute<{ total: number; unsorted: number; prev_total: number }>(sql`
    SELECT count(*)::int AS total, count(*) FILTER (WHERE s.topic_id IS NULL)::int AS unsorted,
           (SELECT count(*)::int FROM signals s WHERE ${prev}) AS prev_total FROM signals s WHERE ${cur}`);
  const make = (r: Raw): TopicRow => ({
    id: r.id, parentId: r.parent_id, name: r.name, description: r.description, status: r.status, origin: r.origin,
    cur: r.cur, prev: r.prev, sentiment: r.sent, negative: r.neg, p: 1, significant: false, children: [],
  });
  const byId = new Map(raw.map(r => [r.id, make(r)]));
  const top: TopicRow[] = [];
  for (const r of byId.values()) {
    const parent = r.parentId ? byId.get(r.parentId) : undefined;
    if (parent) parent.children.push(r); else top.push(r);
  }
  // A topic's numbers include its sub-topics'; sentiment is weighted by count.
  for (const t of top) {
    const own = { n: t.cur, w: (t.sentiment ?? 0) * t.cur, sn: t.sentiment == null ? 0 : t.cur };
    for (const c of t.children) {
      t.cur += c.cur; t.prev += c.prev; t.negative += c.negative;
      if (c.sentiment != null) { own.w += c.sentiment * c.cur; own.sn += c.cur; }
    }
    t.sentiment = own.sn ? own.w / own.sn : null;
  }
  const test = (r: TopicRow) => {
    r.p = r.cur + r.prev >= MIN_TOTAL ? splitPValue(r.cur, r.prev) : 1;
    r.significant = r.p < SIGNIFICANT_AT && r.cur !== r.prev;
    r.children.forEach(test);
    r.children.sort((a, b) => b.cur - a.cur);
  };
  top.forEach(test);
  top.sort((a, b) => b.cur - a.cur || a.name.localeCompare(b.name));
  return { rows: top, unsorted: tot?.unsorted ?? 0, total: tot?.total ?? 0, prevTotal: tot?.prev_total ?? 0 };
}

export type Split = { v: string; n: number; sent: number | null };

export async function topicDetail(ws: string, s: SignalScope, topicIds: string[]) {
  const ids = sql.join(topicIds.map(i => sql`${i}::uuid`), sql`, `);
  const where = sql`${scopeWhere(ws, s, { skip: ["topic"] })} AND s.topic_id IN (${ids})`;
  const by = (col: string) => db.execute<Split>(sql`
    SELECT coalesce(s.${sql.raw(col)}, '—') AS v, count(*)::int AS n, avg(${SENT(sql`s.topic_id`)})::float AS sent
    FROM signals s WHERE ${where} GROUP BY 1 ORDER BY 2 DESC LIMIT 8`);
  const [weeks, versions, langs, kinds] = await Promise.all([
    db.execute<{ wk: string; n: number; sent: number | null }>(sql`
      SELECT to_char(date_trunc('week', s.occurred_at), 'YYYY-MM-DD') AS wk, count(*)::int AS n, avg(${SENT(sql`s.topic_id`)})::float AS sent
      FROM signals s WHERE ${where} GROUP BY 1 ORDER BY 1`),
    by("app_version"), by("lang"), by("kind"),
  ]);
  return { weeks: [...weeks], versions: [...versions], langs: [...langs], kinds: [...kinds] };
}

export type TaxonomyVersion = { version: number; note: string; by: string | null; created_at: string };

export async function taxonomyHistory(ws: string, limit = 100): Promise<TaxonomyVersion[]> {
  return [...await db.execute<TaxonomyVersion>(sql`
    SELECT v.version, v.note, u.name AS by, v.created_at::text AS created_at
    FROM signal_taxonomy_versions v LEFT JOIN workspace_users u ON u.id = v.by_workspace_user_id
    WHERE v.workspace_id = ${ws} ORDER BY v.version DESC LIMIT ${limit}`)];
}

export type ReleaseTopic = { id: string; name: string; cur: number; prev: number; curShare: number; prevShare: number };

// Topic shares in one version against another on the same platform: what a
// release made people talk about more, or less. Sub-topics count to their parent.
export async function releaseTopics(ws: string, s: SignalScope, platform: string, cur: string, prev: string | null): Promise<ReleaseTopic[]> {
  const base = { ...s, platform, topic: null };
  const count = (v: string) => db.execute<{ id: string; name: string; n: number; total: number }>(sql`
    SELECT coalesce(p.id, t.id) AS id, coalesce(p.name, t.name) AS name, count(*)::int AS n,
           (SELECT count(*)::int FROM signals s WHERE ${scopeWhere(ws, { ...base, version: v })}) AS total
    FROM signals s JOIN signal_topics t ON t.id = s.topic_id LEFT JOIN signal_topics p ON p.id = t.parent_id
    WHERE ${scopeWhere(ws, { ...base, version: v })} GROUP BY 1, 2`);
  const [a, b] = await Promise.all([count(cur), prev ? count(prev) : Promise.resolve([])]);
  const out = new Map<string, ReleaseTopic>();
  for (const r of a) out.set(r.id, { id: r.id, name: r.name, cur: r.n, prev: 0, curShare: r.total ? r.n / r.total : 0, prevShare: 0 });
  for (const r of b) {
    const o = out.get(r.id) ?? { id: r.id, name: r.name, cur: 0, prev: 0, curShare: 0, prevShare: 0 };
    o.prev = r.n; o.prevShare = r.total ? r.n / r.total : 0;
    out.set(r.id, o);
  }
  return [...out.values()].sort((x, y) => Math.abs(y.curShare - y.prevShare) - Math.abs(x.curShare - x.prevShare)).slice(0, 8);
}
