import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { db } from "@crumb/db";
import type { SignalScope } from "./scope";
import { compareVersions } from "./types";

// Reads for the Signals pages. Every query is one workspace, a date window
// and the scope's filters (scopeWhere).

type Window = { from: number; to: number }; // days back: [now - from, now - to)

export function scopeWhere(ws: string, s: SignalScope, opts: { skip?: Array<keyof SignalScope>; window?: Window } = {}): SQL {
  const skip = new Set(opts.skip ?? []);
  const w = opts.window ?? { from: s.days, to: 0 };
  const parts: SQL[] = [sql`s.workspace_id = ${ws}`, sql`s.occurred_at >= now() - make_interval(days => ${w.from})`];
  if (w.to > 0) parts.push(sql`s.occurred_at < now() - make_interval(days => ${w.to})`);
  if (s.channel !== "all" && !skip.has("channel")) parts.push(sql`s.channel = ${s.channel}`);
  if (s.kind && !skip.has("kind")) parts.push(sql`s.kind = ${s.kind}`);
  if (s.platform && !skip.has("platform")) parts.push(sql`s.platform = ${s.platform}`);
  if (s.version && !skip.has("version")) parts.push(sql`s.app_version = ${s.version}`);
  if (s.lang && !skip.has("lang")) parts.push(sql`s.lang = ${s.lang}`);
  if (s.rating && !skip.has("rating")) parts.push(s.rating === "low" ? sql`s.rating <= 2` : sql`s.rating = ${Number(s.rating)}`);
  if (s.topic && !skip.has("topic")) {
    parts.push(s.topic === "none" ? sql`s.topic_id IS NULL`
      : sql`s.topic_id IN (SELECT t.id FROM signal_topics t WHERE t.workspace_id = ${ws} AND (t.id = ${s.topic}::uuid OR t.parent_id = ${s.topic}::uuid))`);
  }
  if (s.q && !skip.has("q")) {
    const like = `%${s.q.replace(/([%_\\])/g, "\\$1")}%`;
    parts.push(sql`(s.body ILIKE ${like} OR s.title ILIKE ${like})`);
  }
  return sql.join(parts, sql` AND `);
}

export type SignalRow = {
  id: string; kind: string; channel: string; title: string | null; body: string; rating: number | null; author: string | null;
  url: string | null; occurred_at: string; platform: string | null; app_version: string | null; device: string | null;
  os_version: string | null; lang: string | null; country: string | null; account: string | null; short_id: string | null;
  topic_id: string | null; topic: string | null; topic_source: string | null; sentiment: number | null; gist: string | null;
};

export async function listSignals(ws: string, s: SignalScope, limit = 50, offset = 0): Promise<SignalRow[]> {
  const rows = await db.execute<SignalRow>(sql`
    SELECT s.id, s.kind, s.channel, s.title, s.body, s.rating, s.author, s.url, s.occurred_at::text AS occurred_at, s.platform,
           s.app_version, s.device, s.os_version, s.lang, s.country, a.name AS account, i.short_id,
           s.topic_id, t.name AS topic, s.topic_source, s.sentiment, s.gist
    FROM signals s
    LEFT JOIN signal_topics t ON t.id = s.topic_id
    LEFT JOIN accounts a ON a.id = s.account_id
    LEFT JOIN items i ON i.id = s.item_id
    WHERE ${scopeWhere(ws, s)}
    ORDER BY ${s.sort === "low" ? sql`s.rating ASC NULLS LAST, s.occurred_at DESC` : sql`s.occurred_at DESC`}
    LIMIT ${limit} OFFSET ${offset}`);
  return [...rows];
}

export type SignalSummary = {
  total: number; prev: number; rated: number; avgRating: number | null; low: number; beta: number;
  byKind: Array<{ kind: string; n: number }>;
  byDay: Array<{ day: string; n: number }>;
};

export async function signalSummary(ws: string, s: SignalScope): Promise<SignalSummary> {
  const where = scopeWhere(ws, s);
  const [[head], byKind, byDay, [prev], [beta]] = await Promise.all([
    db.execute<{ total: number; rated: number; avg: number | null; low: number }>(sql`
      SELECT count(*)::int AS total, count(s.rating)::int AS rated, avg(s.rating)::float AS avg,
             count(*) FILTER (WHERE s.rating <= 2)::int AS low
      FROM signals s WHERE ${where}`),
    db.execute<{ kind: string; n: number }>(sql`SELECT s.kind, count(*)::int AS n FROM signals s WHERE ${where} GROUP BY 1 ORDER BY 2 DESC`),
    db.execute<{ day: string; n: number }>(sql`
      SELECT to_char(date_trunc('day', s.occurred_at), 'YYYY-MM-DD') AS day, count(*)::int AS n
      FROM signals s WHERE ${where} GROUP BY 1 ORDER BY 1`),
    // The period before, same length, same filters.
    db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM signals s WHERE ${scopeWhere(ws, s, { window: { from: s.days * 2, to: s.days } })}`),
    db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM signals s WHERE ${scopeWhere(ws, { ...s, channel: "beta" })}`),
  ]);
  return {
    total: head?.total ?? 0, prev: prev?.n ?? 0, rated: head?.rated ?? 0, avgRating: head?.avg ?? null, low: head?.low ?? 0,
    beta: beta?.n ?? 0, byKind: [...byKind], byDay: [...byDay],
  };
}

export type FilterOptions = { kinds: string[]; platforms: string[]; versions: string[]; langs: string[]; topics: Array<{ id: string; name: string }> };

// What the filters can offer: values present in the range, ignoring the
// filter's own choice so a picked value never empties its own list.
export async function signalOptions(ws: string, s: SignalScope): Promise<FilterOptions> {
  const pick = async (col: "kind" | "platform" | "app_version" | "lang", skip: keyof SignalScope, limit: number) =>
    (await db.execute<{ v: string }>(sql`
      SELECT s.${sql.raw(col)} AS v FROM signals s WHERE ${scopeWhere(ws, s, { skip: [skip] })} AND s.${sql.raw(col)} IS NOT NULL
      GROUP BY 1 ORDER BY count(*) DESC LIMIT ${limit}`)).map(r => r.v);
  const [kinds, platforms, versions, langs, topics] = await Promise.all([
    pick("kind", "kind", 20), pick("platform", "platform", 10), pick("app_version", "version", 60), pick("lang", "lang", 40),
    db.execute<{ id: string; name: string }>(sql`
      SELECT t.id, CASE WHEN p.name IS NULL THEN t.name ELSE p.name || ' › ' || t.name END AS name
      FROM signal_topics t LEFT JOIN signal_topics p ON p.id = t.parent_id
      WHERE t.workspace_id = ${ws} AND t.status <> 'retired' ORDER BY 2 LIMIT 200`),
  ]);
  return { kinds, platforms, versions: versions.sort((a, b) => compareVersions(b, a)), langs, topics: [...topics] };
}

// ─── release compare ──────────────────────────────────────────

export type ReleaseStats = {
  version: string; n: number; rated: number; avg: number | null; low: number; beta: number;
  first: string; devices: Array<{ v: string; n: number }>; os: Array<{ v: string; n: number }>;
};

// Every version on one platform, newest release first, over the whole range.
export async function releaseList(ws: string, s: SignalScope, platform: string): Promise<ReleaseStats[]> {
  const scope = { ...s, platform, version: null };
  const where = scopeWhere(ws, scope);
  const rows = await db.execute<Omit<ReleaseStats, "devices" | "os">>(sql`
    SELECT s.app_version AS version, count(*)::int AS n, count(s.rating)::int AS rated, avg(s.rating)::float AS avg,
           count(*) FILTER (WHERE s.rating <= 2)::int AS low, count(*) FILTER (WHERE s.channel = 'beta')::int AS beta,
           min(s.occurred_at)::text AS first
    FROM signals s WHERE ${where} AND s.app_version IS NOT NULL GROUP BY 1`);
  return rows.map(r => ({ ...r, devices: [], os: [] })).sort((a, b) => compareVersions(b.version, a.version));
}

async function top(ws: string, s: SignalScope, col: "device" | "os_version", version: string) {
  return [...await db.execute<{ v: string; n: number }>(sql`
    SELECT s.${sql.raw(col)} AS v, count(*)::int AS n FROM signals s
    WHERE ${scopeWhere(ws, { ...s, version })} AND s.${sql.raw(col)} IS NOT NULL
    GROUP BY 1 ORDER BY 2 DESC LIMIT 5`)];
}

export async function releaseDetail(ws: string, s: SignalScope, r: ReleaseStats): Promise<ReleaseStats> {
  const [devices, os] = await Promise.all([top(ws, s, "device", r.version), top(ws, s, "os_version", r.version)]);
  return { ...r, devices, os };
}
