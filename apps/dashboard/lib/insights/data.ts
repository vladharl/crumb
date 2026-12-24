import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { db, initiatives } from "@crumb/db";
import { shippedAtSql } from "@/lib/roadmap";
import { loopOpenSql } from "@/lib/loop-sql";
import { adoptionAround } from "@/lib/usage/signals";
import { askersSql, itemReachSql, untoldSql } from "@/lib/asker-sql";
import { bucketUnit, priorWindow, type Scope, type ScopePatch } from "./scope";
import {
  filtersSql, inRange, isOpenSql, FIRST_REPLY, FIRST_OUTCOME, FIRST_TOLD, GROUP_ARR, GROUP_REACH, GROUP_LOCATIONS, DECIDED_SQL, areaTreeSql, HAS_OUTCOME,
} from "./scope-sql";

// Every Insights query. Each takes a Ctx (the workspace, the scope and the
// viewer) and returns plain numbers and rows. Counts are unmerged items only,
// so a duplicate folded into its canonical counts once. "Flow" metrics use the
// date range on when a request came in; snapshot metrics (open loops, aging)
// are always "now" and use the filters alone.

/** hideArr: the viewer may not see ARR, so cards get masked amounts (lib/arr-mask). */
export type Ctx = { ws: string; s: Scope; me: string; now: Date; hideArr?: boolean };

/** An ORDER BY that starts with ARR, or its fallback alone when the viewer may not see ARR: the order would tell them. */
const arrFirst = (ctx: Ctx, arr: SQL, rest: SQL): SQL => (ctx.hideArr ? rest : sql`${arr} desc, ${rest}`);

export function withScope(ctx: Ctx, patch: ScopePatch): Ctx {
  return { ...ctx, s: { ...ctx.s, ...patch, range: patch.range ?? ctx.s.range } };
}

async function rows<T>(q: SQL): Promise<T[]> {
  return (await db.execute(q)) as unknown as T[];
}
const num = (v: unknown) => Number(v ?? 0);

function windows(ctx: Ctx, col: SQL = sql`i.created_at`) {
  const { since, until } = ctx.s.range;
  const prev = priorWindow(ctx.s.range, ctx.now);
  return {
    cur: inRange(col, since, until),
    prev: prev ? inRange(col, prev.since, prev.until) : sql`false`,
    hasPrev: !!prev,
  };
}
const F = (ctx: Ctx) => filtersSql(ctx.ws, ctx.s, ctx.me);

// ─── KPIs ────────────────────────────────────────────────────

export type Pair = { cur: number; prev: number; curN: number; prevN: number };
export type Kpis = {
  loop: Pair & { p90: number };
  resp: Pair;
  vol: { cur: number; prev: number };
  hasPrev: boolean;
  open: number;
  openArr: number;
  awaiting: number;
  decided: { n: number; of: number; shipped: number; planned: number; declined: number; aside: number; resolved: number };
  /** `of`: answered requests, and open ones still unanswered past the target. */
  target: { hours: number; within: number; of: number };
  spark: { vol: number[]; loop: number[]; resp: number[] };
};

export async function loadKpis(ctx: Ctx, targetHours: number): Promise<Kpis> {
  const w = windows(ctx);
  const f = F(ctx);
  const [loop, resp, vol, open, decided, spark] = await Promise.all([
    rows<Record<string, unknown>>(sql`
      select
        coalesce(percentile_cont(0.5) within group (order by extract(epoch from (coalesce(cn.at, se.at) - i.created_at))) filter (where ${w.cur}), 0)::float as cur,
        coalesce(percentile_cont(0.9) within group (order by extract(epoch from (coalesce(cn.at, se.at) - i.created_at))) filter (where ${w.cur}), 0)::float as p90,
        coalesce(percentile_cont(0.5) within group (order by extract(epoch from (coalesce(cn.at, se.at) - i.created_at))) filter (where ${w.prev}), 0)::float as prev,
        count(*) filter (where ${w.cur})::int as cur_n,
        count(*) filter (where ${w.prev})::int as prev_n
      from items i join ${FIRST_OUTCOME} se on se.item_id = i.id left join ${FIRST_TOLD} cn on cn.item_id = i.id
      where ${f} and ${HAS_OUTCOME}`),
    rows<Record<string, unknown>>(sql`
      select
        coalesce(percentile_cont(0.5) within group (order by extract(epoch from (fr.at - i.created_at))) filter (where ${w.cur}), 0)::float as cur,
        coalesce(percentile_cont(0.5) within group (order by extract(epoch from (fr.at - i.created_at))) filter (where ${w.prev}), 0)::float as prev,
        count(*) filter (where ${w.cur})::int as cur_n,
        count(*) filter (where ${w.prev})::int as prev_n,
        count(*) filter (where ${w.cur} and fr.at - i.created_at <= make_interval(hours => ${targetHours}))::int as within,
        (select count(*)::int from items i where ${f} and ${w.cur} and ${isOpenSql} and i.created_at < now() - make_interval(hours => ${targetHours})
          and not exists (select 1 from replies x where x.item_id = i.id and x.workspace_user_id is not null and x.internal = false)) as late
      from items i join ${FIRST_REPLY} fr on fr.item_id = i.id
      where ${f}`),
    rows<Record<string, unknown>>(sql`
      select count(*) filter (where ${w.cur})::int as cur, count(*) filter (where ${w.prev})::int as prev
      from items i where ${f}`),
    rows<Record<string, unknown>>(sql`
      with o as (select i.id from items i where ${f} and ${isOpenSql})
      select (select count(*)::int from o) as n,
        crumb_accounts_arr(array(select distinct g.account_id from o join items g on g.id = o.id or g.merged_into_id = o.id)) as arr,
        (select count(*)::int from o where not exists (
          select 1 from replies r where r.item_id = o.id and r.workspace_user_id is not null and r.internal = false)) as awaiting`),
    rows<Record<string, unknown>>(sql`
      select count(*)::int as of,
        count(*) filter (where ${DECIDED_SQL})::int as n,
        count(*) filter (where i.status = 'shipped')::int as shipped,
        count(*) filter (where i.status in ('planned','progress'))::int as planned,
        count(*) filter (where i.status = 'declined')::int as declined,
        count(*) filter (where i.status = 'deferred')::int as aside,
        count(*) filter (where i.status = 'resolved')::int as resolved
      from items i where ${f} and ${w.cur}`),
    // 8-week sparklines, whatever the range: volume, median loop, median reply.
    rows<Record<string, unknown>>(sql`
      select wk,
        (select count(*) from items i where ${f} and i.created_at >= wk and i.created_at < wk + interval '1 week')::int as vol,
        (select coalesce(percentile_cont(0.5) within group (order by extract(epoch from (coalesce(cn.at, se.at) - i.created_at))), 0)
           from items i join ${FIRST_OUTCOME} se on se.item_id = i.id left join ${FIRST_TOLD} cn on cn.item_id = i.id
           where ${f} and ${HAS_OUTCOME} and se.at >= wk and se.at < wk + interval '1 week')::float as loop,
        (select coalesce(percentile_cont(0.5) within group (order by extract(epoch from (fr.at - i.created_at))), 0)
           from items i join ${FIRST_REPLY} fr on fr.item_id = i.id
           where ${f} and fr.at >= wk and fr.at < wk + interval '1 week')::float as resp
      from generate_series(date_trunc('week', now()) - interval '7 weeks', date_trunc('week', now()), interval '1 week') wk
      order by wk`),
  ]);
  const l = loop[0] ?? {}, r = resp[0] ?? {}, v = vol[0] ?? {}, o = open[0] ?? {}, d = decided[0] ?? {};
  return {
    loop: { cur: num(l.cur), prev: num(l.prev), curN: num(l.cur_n), prevN: num(l.prev_n), p90: num(l.p90) },
    resp: { cur: num(r.cur), prev: num(r.prev), curN: num(r.cur_n), prevN: num(r.prev_n) },
    vol: { cur: num(v.cur), prev: num(v.prev) },
    hasPrev: w.hasPrev,
    open: num(o.n),
    openArr: num(o.arr),
    awaiting: num(o.awaiting),
    decided: { n: num(d.n), of: num(d.of), shipped: num(d.shipped), planned: num(d.planned), declined: num(d.declined), aside: num(d.aside), resolved: num(d.resolved) },
    target: { hours: targetHours, within: num(r.within), of: num(r.cur_n) + num(r.late) },
    spark: { vol: spark.map(x => num(x.vol)), loop: spark.map(x => num(x.loop)), resp: spark.map(x => num(x.resp)) },
  };
}

// ─── Trend ───────────────────────────────────────────────────

export type TrendBucket = {
  start: string; // YYYY-MM-DD, UTC
  end: string;
  total: number;
  parts: Record<string, number>;
  top: Array<{ shortId: string; title: string }>;
};

/** Requests per week (or month, past 6 months), split by type or status, with each bucket's top 3 by ARR. */
export async function loadTrend(ctx: Ctx): Promise<{ unit: "week" | "month"; buckets: TrendBucket[] }> {
  const unit = bucketUnit(ctx.s.range, ctx.now);
  const f = F(ctx);
  const step = unit === "week" ? sql`interval '1 week'` : sql`interval '1 month'`;
  const u = unit === "week" ? sql`'week'` : sql`'month'`;
  // All time starts at the first request, at most 24 months back.
  const startSql = ctx.s.range.since
    ? sql`date_trunc(${u}, ${ctx.s.range.since.toISOString()}::timestamptz)`
    : sql`greatest(date_trunc(${u}, coalesce((select min(i.created_at) from items i where ${f}), now())), date_trunc(${u}, now()) - interval '23 months')`;
  const endSql = ctx.s.range.until ? sql`${ctx.s.range.until.toISOString()}::timestamptz - interval '1 second'` : sql`now()`;
  const key = ctx.s.split === "type" ? sql`i.type` : ctx.s.split === "status" ? sql`i.status` : sql`'all'`;
  const data = await rows<{ b: string; k: string; n: number; top: Array<{ s: string; t: string }> | null }>(sql`
    with b as (select generate_series(${startSql}, date_trunc(${u}, ${endSql}), ${step}) as b),
    x as (
      select date_trunc(${u}, i.created_at) as b, ${key} as k, i.short_id, i.title, ${GROUP_ARR} as arr
      from items i where ${f} and ${inRange(sql`i.created_at`, ctx.s.range.since, ctx.s.range.until)}
    )
    select to_char(b.b, 'YYYY-MM-DD') as b, x.k, count(x.k)::int as n,
      (select json_agg(json_build_object('s', y.short_id, 't', y.title)) from (
        select short_id, title from x x2 where x2.b = b.b order by ${arrFirst(ctx, sql`x2.arr`, sql`x2.short_id`)} limit 3) y) as top
    from b left join x on x.b = b.b
    group by b.b, x.k order by b.b`);
  const by = new Map<string, TrendBucket>();
  for (const r of data) {
    let t = by.get(r.b);
    if (!t) {
      const start = new Date(`${r.b}T00:00:00Z`);
      const end = new Date(start);
      if (unit === "week") end.setUTCDate(end.getUTCDate() + 7); else end.setUTCMonth(end.getUTCMonth() + 1);
      t = { start: r.b, end: end.toISOString().slice(0, 10), total: 0, parts: {}, top: (r.top ?? []).map(x => ({ shortId: x.s, title: x.t })) };
      by.set(r.b, t);
    }
    if (r.k != null) { t.parts[r.k] = num(r.n); t.total += num(r.n); }
  }
  return { unit, buckets: [...by.values()] };
}

// ─── Loop health ─────────────────────────────────────────────

export type Funnel = { received: number; replied: number; decided: number; shipped: number; told: number };

/** For requests that came in during the range: how far each got along the loop. */
export async function loadFunnel(ctx: Ctx): Promise<Funnel> {
  const w = windows(ctx);
  const [r] = await rows<Record<string, unknown>>(sql`
    select count(*)::int as received,
      count(*) filter (where exists (select 1 from replies x where x.item_id = i.id and x.workspace_user_id is not null and x.internal = false))::int as replied,
      count(*) filter (where ${DECIDED_SQL})::int as decided,
      count(*) filter (where i.status = 'shipped')::int as shipped,
      count(*) filter (where i.status = 'shipped' and not ${untoldSql(sql`i`)})::int as told
    from items i where ${F(ctx)} and ${w.cur}`);
  return { received: num(r?.received), replied: num(r?.replied), decided: num(r?.decided), shipped: num(r?.shipped), told: num(r?.told) };
}

export type ItemLine = { shortId: string; title: string; account: string; arr: number; at: string };

/** Shipped during the range, and someone who asked hasn't heard. */
export async function loadUntold(ctx: Ctx, limit = 5): Promise<{ n: number; rows: ItemLine[] }> {
  const se = sql`(select item_id, min(at) as at from status_events where to_status = 'shipped' group by item_id)`;
  const where = sql`${F(ctx)} and i.status = 'shipped'
    and ${inRange(sql`s.at`, ctx.s.range.since, ctx.s.range.until)}
    and ${untoldSql(sql`i`)}`;
  const [cnt, list] = await Promise.all([
    rows<{ n: number }>(sql`select count(*)::int as n from items i join ${se} s on s.item_id = i.id where ${where}`),
    rows<Record<string, unknown>>(sql`
      select i.short_id, i.title, a.name as account, a.arr_cents as arr, to_char(s.at, 'YYYY-MM-DD') as at
      from items i join ${se} s on s.item_id = i.id join accounts a on a.id = i.account_id
      where ${where} order by ${arrFirst(ctx, sql`a.arr_cents`, sql`s.at desc`)} limit ${limit}`),
  ]);
  return { n: num(cnt[0]?.n), rows: list.map(lineOf) };
}

const lineOf = (r: Record<string, unknown>): ItemLine => ({
  shortId: String(r.short_id), title: String(r.title), account: String(r.account ?? ""), arr: num(r.arr), at: String(r.at ?? ""),
});

export const AGE_BUCKETS = [
  { key: "a", label: "Under 7 days", from: 0, to: 7 },
  { key: "b", label: "7 to 30 days", from: 7, to: 30 },
  { key: "c", label: "30 to 90 days", from: 30, to: 90 },
  { key: "d", label: "Over 90 days", from: 90, to: 100000 },
] as const;

/** Open loops by age, with the ARR of the accounts in each bucket. */
export async function loadAging(ctx: Ctx): Promise<Array<{ key: string; label: string; n: number; arr: number; from: number; to: number }>> {
  const data = await rows<Record<string, unknown>>(sql`
    with o as (
      select i.id, extract(epoch from (now() - i.created_at)) / 86400 as d from items i where ${F(ctx)} and ${isOpenSql}
    ), b as (
      select case when d < 7 then 'a' when d < 30 then 'b' when d < 90 then 'c' else 'd' end as k, id from o
    )
    select k, count(*)::int as n,
      crumb_accounts_arr(array(select distinct g.account_id from b b2 join items g on g.id = b2.id or g.merged_into_id = b2.id where b2.k = b.k)) as arr
    from b group by k`);
  const by = new Map(data.map(r => [String(r.k), r]));
  return AGE_BUCKETS.map(b => ({ ...b, n: num(by.get(b.key)?.n), arr: num(by.get(b.key)?.arr) }));
}

/** Open loops with no vendor reply yet, oldest first. */
export async function loadOldestWaiting(ctx: Ctx, limit = 5): Promise<ItemLine[]> {
  const data = await rows<Record<string, unknown>>(sql`
    select i.short_id, i.title, a.name as account, a.arr_cents as arr, to_char(i.created_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as at
    from items i join accounts a on a.id = i.account_id
    where ${F(ctx)} and ${isOpenSql} and not exists (
      select 1 from replies r where r.item_id = i.id and r.workspace_user_id is not null and r.internal = false)
    order by i.created_at asc limit ${limit}`);
  return data.map(lineOf);
}

export const SPREAD_BINS = [
  { label: "<1d", to: 1 }, { label: "1-3d", to: 3 }, { label: "3-7d", to: 7 }, { label: "1-2w", to: 14 },
  { label: "2-4w", to: 30 }, { label: "1-2mo", to: 60 }, { label: "2-3mo", to: 90 }, { label: "3mo+", to: Infinity },
];

/** Loop times (days) of requests from the range that reached an outcome. */
export async function loadSpread(ctx: Ctx): Promise<number[]> {
  const data = await rows<{ d: number }>(sql`
    select extract(epoch from (coalesce(cn.at, se.at) - i.created_at)) / 86400 as d
    from items i join ${FIRST_OUTCOME} se on se.item_id = i.id left join ${FIRST_TOLD} cn on cn.item_id = i.id
    where ${F(ctx)} and ${HAS_OUTCOME} and ${windows(ctx).cur}`);
  const bins = SPREAD_BINS.map(() => 0);
  for (const r of data) {
    const d = num(r.d);
    bins[SPREAD_BINS.findIndex(b => d < b.to)]++;
  }
  return bins;
}

/** Requests from the range by their current status, with the ARR behind each (each account once per status). */
/** `joinOpen`: open, in review and set aside as one "open" row, so a customer with requests in two of them counts once. */
export async function loadStatusArr(ctx: Ctx, joinOpen = false): Promise<Array<{ status: string; n: number; arr: number }>> {
  const status = joinOpen ? sql`case when i.status in ('open', 'review', 'deferred') then 'open' else i.status::text end` : sql`i.status::text`;
  const data = await rows<Record<string, unknown>>(sql`
    with x as (select ${status} as status, g.account_id from items i
      join items g on (g.id = i.id or g.merged_into_id = i.id)
      where ${F(ctx)} and ${windows(ctx).cur})
    select s.status, (select count(*)::int from items i where ${F(ctx)} and ${windows(ctx).cur} and ${status} = s.status) as n,
      crumb_accounts_arr(array(select distinct account_id from x where x.status = s.status)) as arr
    from (select distinct status from x) s`);
  return data.map(r => ({ status: String(r.status), n: num(r.n), arr: num(r.arr) }));
}

export type TeamRow = { id: string | null; name: string; open: number; resp: number; respN: number; closed: number };

/** Per teammate: open loops now, median first reply and loops closed in the range. */
export async function loadTeam(ctx: Ctx): Promise<TeamRow[]> {
  const f = F(ctx);
  const data = await rows<Record<string, unknown>>(sql`
    with base as (select i.* from items i where ${f})
    select u.id, coalesce(u.name, 'Unassigned') as name,
      count(*) filter (where ${loopOpenSqlRaw()})::int as open,
      coalesce(percentile_cont(0.5) within group (order by extract(epoch from (fr.at - b.created_at))) filter (where ${inRange(sql`b.created_at`, ctx.s.range.since, ctx.s.range.until)} and fr.at is not null), 0)::float as resp,
      count(fr.at) filter (where ${inRange(sql`b.created_at`, ctx.s.range.since, ctx.s.range.until)})::int as resp_n,
      count(*) filter (where b.status in ('shipped','declined','resolved') and exists (
        select 1 from status_events e where e.item_id = b.id and e.to_status in ('shipped','declined','resolved') and ${inRange(sql`e.at`, ctx.s.range.since, ctx.s.range.until)}))::int as closed
    from base b left join workspace_users u on u.id = b.assignee_id
    left join ${FIRST_REPLY} fr on fr.item_id = b.id
    group by u.id, u.name order by open desc, name`);
  return data.map(r => ({ id: r.id ? String(r.id) : null, name: String(r.name), open: num(r.open), resp: num(r.resp), respN: num(r.resp_n), closed: num(r.closed) }));
}
function loopOpenSqlRaw(): SQL {
  return sql`b.status not in ('shipped','declined','duplicate','resolved')`;
}

// ─── Revenue ─────────────────────────────────────────────────

/** One line of "What should we build?": an area with several open ideas, or one request. */
export type NeedRow = {
  key: string; title: string; shortId: string | null; area: { id: string; name: string } | null;
  n: number; asks: string[]; status: string; arr: number; reach: number; locations: number;
};

/**
 * What nobody has decided on yet (Open or In review). Ideas that are not on
 * the roadmap are grouped by area, because ten customers rarely ask in the
 * same words; one without an area stands alone. Bugs are their own list, one
 * line each. Both go by how many customers ask, or by ARR or locations when
 * the reader picks that. An account and the parent above it count once.
 */
export async function loadNeeds(ctx: Ctx): Promise<{ build: NeedRow[]; fix: NeedRow[] }> {
  const order = ctx.s.rank === "arr" ? sql`arr desc, reach desc` : ctx.s.rank === "locations" ? sql`locations desc, reach desc` : ctx.hideArr ? sql`reach desc` : sql`reach desc, arr desc`;
  const list = await rows<Record<string, unknown>>(sql`
    with base as (
      select i.id, i.short_id, i.title, i.status, i.created_at, i.type = 'bug' as bug, i.product_area_id as area,
        case when i.type = 'bug' or i.product_area_id is null then i.id::text else i.product_area_id::text end as grp,
        ${GROUP_REACH} as reach
      from items i
      where ${F(ctx)} and i.status in ('open','review') and (i.type = 'bug' or (i.type = 'idea' and i.initiative_id is null))
    ), asking as (
      select b.grp, array_agg(distinct case when ga.level = 'location' and ga.parent_account_id is not null then ga.parent_account_id else ga.id end) as ids
      from base b join items g on g.id = b.id or g.merged_into_id = b.id join accounts ga on ga.id = g.account_id
      group by b.grp
    )
    select b.grp, bool_or(b.bug) as bug, count(*)::int as n, min(b.status) as status, min(b.short_id) as short_id,
      (array_agg(b.title order by b.reach desc, b.created_at desc))[1:2] as asks,
      min(b.area::text) as area_id, (select pa.name from product_areas pa where pa.id = min(b.area::text)::uuid) as area,
      cardinality(k.ids) as reach,
      crumb_accounts_arr(k.ids) as arr,
      (select count(*)::int from accounts l where l.workspace_id = ${ctx.ws}::uuid and l.level = 'location' and (l.id = any(k.ids) or l.parent_account_id = any(k.ids))) as locations
    from base b join asking k on k.grp = b.grp
    group by b.grp, k.ids
    order by ${order}, max(b.created_at) desc`);
  const all = list.map(r => {
    const n = num(r.n), asks = (r.asks as string[]) ?? [];
    return {
      bug: r.bug === true, key: String(r.grp), n, asks, status: String(r.status),
      title: n > 1 ? String(r.area) : asks[0] ?? "", shortId: n > 1 ? null : String(r.short_id),
      area: r.area_id && r.area ? { id: String(r.area_id), name: String(r.area) } : null,
      arr: num(r.arr), reach: num(r.reach), locations: num(r.locations),
    };
  });
  const pick = (bug: boolean) => all.filter(r => r.bug === bug).map(({ bug: _, ...r }) => r);
  return { build: pick(false), fix: pick(true) };
}

export type AccountRow = { id: string; name: string; arr: number; fresh: number; open: number; last: string | null; spark: number[] };

/** Accounts with feedback in scope: new in the range, open now, last contact and a 12-week sparkline. */
export async function loadTopAccounts(ctx: Ctx, limit = 8): Promise<AccountRow[]> {
  const f = F(ctx);
  const data = await rows<Record<string, unknown>>(sql`
    with x as (select distinct i.id, i.status, i.created_at, g.account_id from items i
      join items g on g.id = i.id or g.merged_into_id = i.id where ${f}${ctx.s.account ? sql` and g.account_id = ${ctx.s.account}::uuid` : sql``})
    select a.id, a.name, a.arr_cents as arr,
      count(*) filter (where ${inRange(sql`x.created_at`, ctx.s.range.since, ctx.s.range.until)})::int as fresh,
      count(*) filter (where x.status not in ('shipped','declined','duplicate','resolved'))::int as open,
      to_char(greatest(max(x.created_at), (select max(r.created_at) from replies r join items ri on ri.id = r.item_id
        where ri.account_id = a.id and r.workspace_user_id is null)), 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as last,
      (select json_agg(coalesce(c.n, 0) order by wk) from generate_series(date_trunc('week', now()) - interval '11 weeks', date_trunc('week', now()), interval '1 week') wk
        left join (select date_trunc('week', y.created_at) as w, count(*) as n from x y where y.account_id = a.id group by 1) c on c.w = wk) as spark
    from x join accounts a on a.id = x.account_id
    group by a.id, a.name, a.arr_cents
    having count(*) filter (where x.status not in ('shipped','declined','duplicate','resolved')) > 0
        or count(*) filter (where ${inRange(sql`x.created_at`, ctx.s.range.since, ctx.s.range.until)}) > 0
    order by ${arrFirst(ctx, sql`a.arr_cents`, sql`open desc, a.name`)} limit ${limit}`);
  return data.map(r => ({ id: String(r.id), name: String(r.name), arr: num(r.arr), fresh: num(r.fresh), open: num(r.open), last: r.last ? String(r.last) : null, spark: ((r.spark as number[] | null) ?? []).map(num) }));
}

/** ARR behind what shipped, per month (by first ship date), each account once a month. */
export async function loadShippedByMonth(ctx: Ctx): Promise<Array<{ month: string; arr: number; n: number }>> {
  const since = ctx.s.range.since && ctx.s.range.since.getTime() < ctx.now.getTime() - 300 * 86_400_000
    ? ctx.s.range.since : new Date(ctx.now.getTime() - 335 * 86_400_000);
  const data = await rows<Record<string, unknown>>(sql`
    with s as (select item_id, min(at) as at from status_events where to_status = 'shipped' group by item_id),
    x as (select date_trunc('month', s.at) as m, i.id, g.account_id from items i join s on s.item_id = i.id
      join items g on (g.id = i.id or g.merged_into_id = i.id)
      where ${F(ctx)} and i.status = 'shipped' and ${inRange(sql`s.at`, since, ctx.s.range.until)})
    select to_char(mm, 'YYYY-MM') as month,
      (select count(distinct id)::int from x where x.m = mm) as n,
      crumb_accounts_arr(array(select distinct account_id from x where x.m = mm)) as arr
    from generate_series(date_trunc('month', ${since.toISOString()}::timestamptz), date_trunc('month', ${(ctx.s.range.until ?? ctx.now).toISOString()}::timestamptz - interval '1 second'), interval '1 month') mm
    order by mm`);
  return data.map(r => ({ month: String(r.month), arr: num(r.arr), n: num(r.n) }));
}

/** Shipped in the range (by first ship date), each with every account behind it. */
export async function loadShipped(ctx: Ctx): Promise<{ list: Array<{ shortId: string; title: string; accounts: number; arr: number }>; accounts: number; arr: number }> {
  const data = await rows<Record<string, unknown>>(sql`
    with x as (
      select i.id, i.short_id, i.title, ${askersSql(sql`i`)} as ids from items i
      join (select item_id, min(at) as at from status_events where to_status = 'shipped' group by item_id) se on se.item_id = i.id
      where ${F(ctx)} and i.status = 'shipped' and ${inRange(sql`se.at`, ctx.s.range.since, ctx.s.range.until)}
    ), every as (select array(select distinct unnest(x.ids) from x) as ids)
    select x.short_id, x.title, crumb_accounts_count(x.ids) as accounts, crumb_accounts_arr(x.ids) as arr,
      crumb_accounts_count(e.ids) as all_accounts, crumb_accounts_arr(e.ids) as all_arr
    from x cross join every e`);
  const list = data
    .map(r => ({ shortId: String(r.short_id), title: String(r.title), accounts: num(r.accounts), arr: num(r.arr) }))
    .sort((x, y) => (ctx.hideArr ? 0 : y.arr - x.arr) || y.accounts - x.accounts);
  return { list, accounts: num(data[0]?.all_accounts), arr: num(data[0]?.all_arr) };
}

/** High-ARR accounts with no feedback in 60 days: silence can be a churn signal. */
export async function loadQuiet(ctx: Ctx, limit = 6): Promise<Array<{ id: string; name: string; arr: number; lastFeedback: string | null; lastUse: string | null }>> {
  const tier = ctx.s.tier ? sql`and ${filtersTierOnly(ctx)}` : sql``;
  const data = await rows<Record<string, unknown>>(sql`
    select a.id, a.name, a.arr_cents as arr,
      to_char((select max(i.created_at) from items i where i.account_id = a.id), 'YYYY-MM-DD') as last_feedback,
      to_char((select max(u.ts) from usage_events u where u.account_id = a.id), 'YYYY-MM-DD') as last_use
    from accounts a
    where a.workspace_id = ${ctx.ws}::uuid and a.arr_cents > 0 ${tier}
      and not exists (select 1 from items i where i.account_id = a.id and i.created_at > now() - interval '60 days')
    order by ${arrFirst(ctx, sql`a.arr_cents`, sql`a.name`)} limit ${limit}`);
  return data.map(r => ({ id: String(r.id), name: String(r.name), arr: num(r.arr), lastFeedback: r.last_feedback ? String(r.last_feedback) : null, lastUse: r.last_use ? String(r.last_use) : null }));
}
function filtersTierOnly(ctx: Ctx): SQL {
  const t = ctx.s.tier;
  return t === "enterprise" ? sql`a.arr_cents >= 10000000`
    : t === "mid" ? sql`a.arr_cents >= 1000000 and a.arr_cents < 10000000`
    : t === "smb" ? sql`a.arr_cents > 0 and a.arr_cents < 1000000`
    : sql`a.arr_cents <= 0`;
}

/** Volume by account ARR tier, in the range. */
export async function loadTiers(ctx: Ctx): Promise<Array<{ tier: string; n: number }>> {
  const data = await rows<Record<string, unknown>>(sql`
    select case when a.arr_cents >= 10000000 then 'enterprise' when a.arr_cents >= 1000000 then 'mid'
      when a.arr_cents > 0 then 'smb' else 'none' end as tier, count(*)::int as n
    from items i join accounts a on a.id = i.account_id where ${F(ctx)} and ${windows(ctx).cur} group by 1`);
  return data.map(r => ({ tier: String(r.tier), n: num(r.n) }));
}

// ─── One customer ────────────────────────────────────────────

export type AccountHead = {
  id: string; name: string; arr: number; open: number; loop: number; loopN: number; wsLoop: number;
  shipped: number; people: number; last: string | null; requests: number;
};

/** People on account `a` who sent a request or answered on one; an imported contact who never wrote is not one. */
const WROTE_IN = sql`(select count(*)::int from account_users au where au.account_id = a.id
  and (exists (select 1 from items w where w.submitter_id = au.id) or exists (select 1 from replies w where w.account_user_id = au.id)))`;

export async function loadAccountHead(ctx: Ctx): Promise<AccountHead | null> {
  if (!ctx.s.account) return null;
  const w = windows(ctx);
  const ws = withScope(ctx, { account: null });
  const [a] = await rows<Record<string, unknown>>(sql`
    select a.id, a.name, a.arr_cents as arr,
      (select count(*)::int from items i where ${F(ctx)} and ${isOpenSql}) as open,
      (select count(*)::int from items i where ${F(ctx)} and ${w.cur}) as requests,
      ${WROTE_IN} as people,
      (select coalesce(percentile_cont(0.5) within group (order by extract(epoch from (coalesce(cn.at, se.at) - i.created_at))), 0)::float
        from items i join ${FIRST_OUTCOME} se on se.item_id = i.id left join ${FIRST_TOLD} cn on cn.item_id = i.id where ${F(ctx)} and ${HAS_OUTCOME} and ${w.cur}) as loop,
      (select count(*)::int from items i join ${FIRST_OUTCOME} se on se.item_id = i.id where ${F(ctx)} and ${HAS_OUTCOME} and ${w.cur}) as loop_n,
      (select coalesce(percentile_cont(0.5) within group (order by extract(epoch from (coalesce(cn.at, se.at) - i.created_at))), 0)::float
        from items i join ${FIRST_OUTCOME} se on se.item_id = i.id left join ${FIRST_TOLD} cn on cn.item_id = i.id where ${F(ws)} and ${HAS_OUTCOME} and ${w.cur}) as ws_loop,
      (select count(*)::int from items i join (select item_id, min(at) as at from status_events where to_status = 'shipped' group by item_id) s on s.item_id = i.id
        where ${F(ctx)} and i.status = 'shipped' and ${inRange(sql`s.at`, ctx.s.range.since, ctx.s.range.until)}) as shipped,
      to_char(greatest(
        (select max(i.created_at) from items i where i.account_id = a.id),
        (select max(r.created_at) from replies r join items ri on ri.id = r.item_id where ri.account_id = a.id and r.workspace_user_id is null)
      ), 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as last
    from accounts a where a.id = ${ctx.s.account}::uuid and a.workspace_id = ${ctx.ws}::uuid`);
  if (!a) return null;
  return {
    id: String(a.id), name: String(a.name), arr: num(a.arr), open: num(a.open), loop: num(a.loop), loopN: num(a.loop_n),
    wsLoop: num(a.ws_loop), shipped: num(a.shipped), people: num(a.people), last: a.last ? String(a.last) : null, requests: num(a.requests),
  };
}

export type TimelineEvent = { at: string; kind: "asked" | "replied" | "status" | "told"; status?: string; shortId: string; title: string };

/** One account's story in the range: what they asked, our replies, status moves and when they were told. */
export async function loadTimeline(ctx: Ctx, limit = 30): Promise<TimelineEvent[]> {
  if (!ctx.s.account) return [];
  // Their own requests, a merged one too: what others wrote on the request it
  // was merged into is not this customer's story, but its status moves are.
  const f = F(withScope(ctx, { tier: null }));
  const own = sql`with own as (select o.id, i.id as main, o.short_id, o.title, o.created_at, o.account_id from items i
    join items o on (o.id = i.id or o.merged_into_id = i.id) and o.account_id = ${ctx.s.account}::uuid where ${f})`;
  const r = (col: SQL) => inRange(col, ctx.s.range.since, ctx.s.range.until);
  const data = await rows<Record<string, unknown>>(sql`
    ${own} select * from (
      select o.created_at as at, 'asked' as kind, null as status, o.short_id, o.title from own o where ${r(sql`o.created_at`)}
      union all
      select x.created_at, 'replied', null, o.short_id, o.title from replies x join own o on o.id = x.item_id
        where x.workspace_user_id is not null and x.internal = false and ${r(sql`x.created_at`)}
      union all
      select * from (select distinct on (e.id) e.at, 'status', e.to_status, o.short_id, o.title from status_events e join own o on o.main = e.item_id
        where e.to_status in ('planned','progress','shipped','declined') and ${r(sql`e.at`)} order by e.id, o.created_at) st
      union all
      select c.sent_at, 'told', c.to_status, o.short_id, o.title from customer_notifications c join own o on o.id = c.item_id
        where c.kind = 'status' and ${r(sql`c.sent_at`)}
    ) t order by at desc limit ${limit}`);
  return data.map(x => ({
    at: new Date(String(x.at)).toISOString(), kind: String(x.kind) as TimelineEvent["kind"],
    status: x.status ? String(x.status) : undefined, shortId: String(x.short_id), title: String(x.title),
  }));
}

// ─── Themes and product ──────────────────────────────────────

export type ThemeRow = { id: string; name: string; cur: number; prev: number };

/** Themes from the product map (each theme counts its areas), or initiatives when there is no map. */
export async function loadThemes(ctx: Ctx): Promise<{ from: "map" | "initiatives"; rows: ThemeRow[] }> {
  const w = windows(ctx);
  const f = F(ctx);
  const map = await rows<Record<string, unknown>>(sql`
    select t.id, t.name,
      (select count(*)::int from items i where ${f} and ${w.cur} and i.product_area_id in ${areaTreeSql(sql`t.id`)}) as cur,
      (select count(*)::int from items i where ${f} and ${w.prev} and i.product_area_id in ${areaTreeSql(sql`t.id`)}) as prev
    from product_areas t where t.workspace_id = ${ctx.ws}::uuid and t.parent_id is null`);
  if (map.length) {
    return { from: "map", rows: map.map(themeRow).filter(r => r.cur || r.prev).sort((a, b) => b.cur - a.cur).slice(0, 8) };
  }
  const ini = await rows<Record<string, unknown>>(sql`
    select n.id, n.name,
      count(*) filter (where ${w.cur})::int as cur, count(*) filter (where ${w.prev})::int as prev
    from items i join initiatives n on n.id = i.initiative_id where ${f}
    group by n.id, n.name having count(*) filter (where ${w.cur}) > 0 or count(*) filter (where ${w.prev}) > 0
    order by cur desc limit 8`);
  return { from: "initiatives", rows: ini.map(themeRow) };
}
const themeRow = (r: Record<string, unknown>): ThemeRow => ({ id: String(r.id), name: String(r.name), cur: num(r.cur), prev: num(r.prev) });

/** Every product area (each counts the areas below it), or initiatives when there is no map, in both periods. */
export async function loadMoverCounts(ctx: Ctx): Promise<{ from: "map" | "initiatives"; hasPrev: boolean; rows: ThemeRow[] }> {
  const w = windows(ctx);
  if (!w.hasPrev) return { from: "map", hasPrev: false, rows: [] };
  const f = F(ctx);
  const map = await rows<Record<string, unknown>>(sql`
    with recursive tree as (
      select id as root, id from product_areas where workspace_id = ${ctx.ws}::uuid
      union all select t.root, p.id from product_areas p join tree t on p.parent_id = t.id
    )
    select a.id, a.name,
      count(i.id) filter (where ${w.cur})::int as cur, count(i.id) filter (where ${w.prev})::int as prev
    from product_areas a join tree t on t.root = a.id
    left join items i on i.product_area_id = t.id and ${f}
    where a.workspace_id = ${ctx.ws}::uuid
    group by a.id, a.name`);
  if (map.length) return { from: "map", hasPrev: true, rows: map.map(themeRow) };
  const ini = await rows<Record<string, unknown>>(sql`
    select n.id, n.name,
      count(*) filter (where ${w.cur})::int as cur, count(*) filter (where ${w.prev})::int as prev
    from items i join initiatives n on n.id = i.initiative_id where ${f}
    group by n.id, n.name`);
  return { from: "initiatives", hasPrev: true, rows: ini.map(themeRow) };
}

/** Requests per product area per bucket (the last 8 buckets of the range), busiest areas first. */
export async function loadHeatmap(ctx: Ctx): Promise<{ unit: "week" | "month"; cols: string[]; rows: Array<{ id: string; name: string; cells: number[] }> }> {
  const unit = bucketUnit(ctx.s.range, ctx.now);
  const u = unit === "week" ? sql`'week'` : sql`'month'`;
  const step = unit === "week" ? sql`interval '1 week'` : sql`interval '1 month'`;
  const end = ctx.s.range.until ? sql`${ctx.s.range.until.toISOString()}::timestamptz - interval '1 second'` : sql`now()`;
  const data = await rows<Record<string, unknown>>(sql`
    with cols as (select generate_series(date_trunc(${u}, ${end}) - 7 * ${step}, date_trunc(${u}, ${end}), ${step}) as c),
    x as (select i.product_area_id as pa, date_trunc(${u}, i.created_at) as c from items i
      where ${F(ctx)} and i.product_area_id is not null and i.created_at >= (select min(c) from cols))
    select p.id, p.name, to_char(cols.c, 'YYYY-MM-DD') as c, (select count(*)::int from x where x.pa = p.id and x.c = cols.c) as n
    from product_areas p cross join cols
    where p.workspace_id = ${ctx.ws}::uuid and p.id in (select pa from x)
    order by p.id, cols.c`);
  const cols = [...new Set(data.map(r => String(r.c)))].sort();
  const by = new Map<string, { id: string; name: string; cells: number[] }>();
  for (const r of data) {
    const id = String(r.id);
    const row = by.get(id) ?? { id, name: String(r.name), cells: cols.map(() => 0) };
    row.cells[cols.indexOf(String(r.c))] = num(r.n);
    by.set(id, row);
  }
  const list = [...by.values()].sort((a, b) => b.cells.reduce((s, n) => s + n, 0) - a.cells.reduce((s, n) => s + n, 0)).slice(0, 8);
  return { unit, cols, rows: list };
}

/** Bugs per month in the range by AI severity (Cloud fills it; elsewhere all read "not rated"). */
export async function loadSeverity(ctx: Ctx): Promise<Array<{ month: string; critical: number; high: number; medium: number; low: number; none: number }>> {
  const since = ctx.s.range.since ?? new Date(ctx.now.getTime() - 335 * 86_400_000);
  const data = await rows<Record<string, unknown>>(sql`
    select to_char(mm, 'YYYY-MM') as month,
      count(i.id) filter (where i.ai_severity = 'critical')::int as critical,
      count(i.id) filter (where i.ai_severity = 'high')::int as high,
      count(i.id) filter (where i.ai_severity = 'medium')::int as medium,
      count(i.id) filter (where i.ai_severity = 'low')::int as low,
      count(i.id) filter (where i.ai_severity is null)::int as none
    from generate_series(date_trunc('month', ${since.toISOString()}::timestamptz), date_trunc('month', ${(ctx.s.range.until ?? ctx.now).toISOString()}::timestamptz - interval '1 second'), interval '1 month') mm
    left join items i on ${F(withScope(ctx, { type: "bug" }))} and date_trunc('month', i.created_at) = mm
      and ${inRange(sql`i.created_at`, ctx.s.range.since, ctx.s.range.until)}
    group by mm order by mm`);
  return data.map(r => ({ month: String(r.month), critical: num(r.critical), high: num(r.high), medium: num(r.medium), low: num(r.low), none: num(r.none) })).slice(-12);
}

/** Shipped initiatives with tracked events: accounts using them 30 days before vs after shipping. */
export async function loadImpact(ctx: Ctx, limit = 4): Promise<Array<{ id: string; name: string; shippedAt: string; before: number; after: number }>> {
  const ini = await db
    .select({ id: initiatives.id, name: initiatives.name, names: initiatives.trackedEventNames, shippedAt: shippedAtSql() })
    .from(initiatives)
    .where(sql`${initiatives.workspaceId} = ${ctx.ws}::uuid and ${initiatives.status} = 'shipped' and coalesce(array_length(${initiatives.trackedEventNames}, 1), 0) > 0`)
    .limit(20);
  const shipped = ini.filter(i => i.shippedAt).sort((a, b) => b.shippedAt!.getTime() - a.shippedAt!.getTime()).slice(0, limit);
  const out = await Promise.all(shipped.map(async i => {
    const a = await adoptionAround({ workspaceId: ctx.ws, eventNames: i.names ?? [], pivot: i.shippedAt!, windowDays: 30 });
    return a ? { id: i.id, name: i.name, shippedAt: i.shippedAt!.toISOString(), before: a.before, after: a.after } : null;
  }));
  return out.filter((x): x is NonNullable<typeof x> => !!x);
}

/** Mean AI sentiment per bucket of the range (Cloud only writes it). */
export async function loadSentiment(ctx: Ctx): Promise<Array<{ start: string; avg: number | null; n: number }>> {
  const unit = bucketUnit(ctx.s.range, ctx.now);
  const u = unit === "week" ? sql`'week'` : sql`'month'`;
  const step = unit === "week" ? sql`interval '1 week'` : sql`interval '1 month'`;
  const since = ctx.s.range.since ?? new Date(ctx.now.getTime() - 335 * 86_400_000);
  const end = ctx.s.range.until ? sql`${ctx.s.range.until.toISOString()}::timestamptz - interval '1 second'` : sql`now()`;
  const data = await rows<Record<string, unknown>>(sql`
    select to_char(b, 'YYYY-MM-DD') as b, avg(i.ai_sentiment)::float as avg, count(i.ai_sentiment)::int as n
    from generate_series(date_trunc(${u}, ${since.toISOString()}::timestamptz), date_trunc(${u}, ${end}), ${step}) b
    left join items i on ${F(ctx)} and date_trunc(${u}, i.created_at) = b and i.ai_sentiment is not null
    group by b order by b`);
  return data.map(r => ({ start: String(r.b), avg: r.avg == null ? null : num(r.avg), n: num(r.n) }));
}

/** Volume by type and by source, in the range. */
export async function loadMix(ctx: Ctx): Promise<{ types: Array<{ key: string; n: number }>; sources: Array<{ key: string; n: number }> }> {
  const w = windows(ctx);
  const [t, s] = await Promise.all([
    rows<Record<string, unknown>>(sql`select i.type as k, count(*)::int as n from items i where ${F(ctx)} and ${w.cur} group by 1 order by 2 desc`),
    rows<Record<string, unknown>>(sql`select coalesce(i.source, 'native') as k, count(*)::int as n from items i where ${F(ctx)} and ${w.cur} group by 1 order by 2 desc`),
  ]);
  return { types: t.map(r => ({ key: String(r.k), n: num(r.n) })), sources: s.map(r => ({ key: String(r.k), n: num(r.n) })) };
}

/** Any feedback at all, ever. None means a brand-new workspace. */
export async function hasAnyFeedback(ws: string): Promise<boolean> {
  const [r] = await rows<{ found: boolean }>(sql`select exists (select 1 from items i where i.workspace_id = ${ws}::uuid) as found`);
  return !!r?.found;
}

/** The choices the filter menus offer. */
export async function loadFilterOptions(ws: string) {
  const [accounts, tags, members, inis, areas, sources, fields, lines, cohorts] = await Promise.all([
    rows<{ id: string; name: string; arr: unknown }>(sql`select id, name, arr_cents as arr from accounts where workspace_id = ${ws}::uuid order by arr_cents desc, name limit 500`),
    rows<{ id: string; name: string }>(sql`select id, name from tags where workspace_id = ${ws}::uuid order by name`),
    rows<{ id: string; name: string }>(sql`select id, name from workspace_users where workspace_id = ${ws}::uuid order by name`),
    rows<{ id: string; name: string }>(sql`select id, name from initiatives where workspace_id = ${ws}::uuid and status <> 'parked' order by name`),
    rows<{ id: string; name: string; parent: string | null }>(sql`
      select p.id, case when p.parent_id is null then p.name else t.name || ' › ' || p.name end as name, p.parent_id as parent
      from product_areas p left join product_areas t on t.id = p.parent_id where p.workspace_id = ${ws}::uuid
      order by coalesce(t.position, p.position), coalesce(t.name, p.name), p.parent_id nulls first, p.position, p.name`),
    rows<{ k: string }>(sql`select distinct coalesce(source, 'native') as k from items where workspace_id = ${ws}::uuid order by 1`),
    rows<{ id: string; label: string; options: string[] }>(sql`
      select id, label, options from custom_fields
      where workspace_id = ${ws}::uuid and type in ('select', 'multi_select')
      order by case entity when 'account' then 0 else 1 end, position, created_at`),
    rows<{ id: string; name: string }>(sql`select id, name from product_lines where workspace_id = ${ws}::uuid order by position, name`),
    rows<{ id: string; name: string }>(sql`select id, name from cohorts where workspace_id = ${ws}::uuid and selected order by name`),
  ]);
  return {
    accounts: accounts.map(a => ({ id: a.id, name: a.name, arr: num(a.arr) })),
    tags, members, initiatives: inis, areas, sources: sources.map(s => s.k), fields, lines, cohorts,
  };
}

export type Topic = { name: string; size: number; recent: number; shortIds: string[]; titles: string[] };

/**
 * Emerging topics (Cloud: needs embeddings). Requests from the last 28 days
 * that belong to no initiative, grouped when their embeddings sit close.
 * A group of three or more is a topic, named after its most connected
 * request. `recent` counts the last 7 days, so a growing topic shows it.
 */
export async function loadEmerging(ctx: Ctx, limit = 5): Promise<Topic[]> {
  const f = F(withScope(ctx, { initiative: null }));
  const pairs = await rows<{ a: string; b: string }>(sql`
    with x as (
      select i.id, e.embedding from items i join item_embeddings e on e.item_id = i.id
      where ${f} and i.initiative_id is null and i.created_at > now() - interval '28 days'
      order by i.created_at desc limit 300
    )
    select x1.id as a, x2.id as b from x x1 join x x2 on x1.id < x2.id
    where (x1.embedding <=> x2.embedding) < 0.22`);
  if (!pairs.length) return [];
  const parent = new Map<string, string>();
  const find = (k: string): string => { const p = parent.get(k) ?? k; if (p === k) return k; const r = find(p); parent.set(k, r); return r; };
  const degree = new Map<string, number>();
  for (const { a, b } of pairs) {
    parent.set(find(a), find(b));
    degree.set(a, (degree.get(a) ?? 0) + 1);
    degree.set(b, (degree.get(b) ?? 0) + 1);
  }
  const groups = new Map<string, string[]>();
  for (const k of degree.keys()) groups.set(find(k), [...(groups.get(find(k)) ?? []), k]);
  const big = [...groups.values()].filter(g => g.length >= 3);
  if (!big.length) return [];
  const ids = big.flat();
  const info = await rows<{ id: string; short_id: string; title: string; recent: boolean }>(sql`
    select id, short_id, title, created_at > now() - interval '7 days' as recent from items where id in (${sql.join(ids.map(x => sql`${x}::uuid`), sql`, `)})`);
  const by = new Map(info.map(r => [r.id, r]));
  return big
    .map(g => {
      const hub = [...g].sort((a, b) => (degree.get(b) ?? 0) - (degree.get(a) ?? 0))[0];
      return {
        name: by.get(hub)?.title ?? "Topic",
        size: g.length,
        recent: g.filter(k => by.get(k)?.recent).length,
        shortIds: g.map(k => by.get(k)?.short_id).filter((x): x is string => !!x),
        titles: g.map(k => by.get(k)?.title).filter((x): x is string => !!x).slice(0, 4),
      };
    })
    .sort((a, b) => b.recent - a.recent || b.size - a.size)
    .slice(0, limit);
}

// ─── Loop health by segment ──────────────────────────────────

export type SegmentSplit = "tier" | "queue" | `field:${string}`;
export type SegmentRow = { key: string; n: number; resp: number; respN: number; decide: number; decideN: number; closed: number; told: number };

/**
 * Loop metrics for requests from the range, split by a segment: the asking
 * account's ARR tier, the request's queue, or an account pick-one field.
 * Median time to first reply, median time to a decision, and the share of
 * closed loops whose requester was told.
 */
export async function loadLoopBySegment(ctx: Ctx, split: SegmentSplit): Promise<SegmentRow[]> {
  const f = F(ctx);
  const key = split === "tier"
    ? sql`case when a.arr_cents >= 10000000 then 'enterprise' when a.arr_cents >= 1000000 then 'mid' when a.arr_cents > 0 then 'smb' else 'none' end`
    : split === "queue" ? sql`coalesce(q.name, '')`
    : sql`coalesce(a.custom_values ->> ${split.slice(6)}, '')`;
  const data = await rows<Record<string, unknown>>(sql`
    with base as (
      select i.id, i.created_at, i.status, ${key} as k from items i
      join accounts a on a.id = i.account_id
      left join queues q on q.id = i.queue_id
      where ${f} and ${inRange(sql`i.created_at`, ctx.s.range.since, ctx.s.range.until)}
    ),
    decided as (
      select e.item_id, min(e.at) as at from status_events e
      where e.from_status is not null and e.to_status in ('planned','progress','shipped','declined','deferred') group by e.item_id
    )
    select b.k,
      count(*)::int as n,
      coalesce(percentile_cont(0.5) within group (order by extract(epoch from (fr.at - b.created_at))) filter (where fr.at is not null), 0)::float as resp,
      count(fr.at)::int as resp_n,
      coalesce(percentile_cont(0.5) within group (order by extract(epoch from (d.at - b.created_at))) filter (where d.at is not null), 0)::float as decide,
      count(d.at)::int as decide_n,
      count(*) filter (where b.status in ('shipped','declined'))::int as closed,
      count(*) filter (where b.status in ('shipped','declined') and not ${untoldSql(sql`b`)})::int as told
    from base b
    left join ${FIRST_REPLY} fr on fr.item_id = b.id
    left join decided d on d.item_id = b.id
    group by b.k order by n desc, b.k`);
  return data.map(r => ({
    key: String(r.k ?? ""), n: num(r.n), resp: num(r.resp), respN: num(r.resp_n),
    decide: num(r.decide), decideN: num(r.decide_n), closed: num(r.closed), told: num(r.told),
  }));
}

// ─── Portfolio (product lines side by side) ──────────────────

export type LineRow = {
  id: string | null; name: string; owner: string | null;
  n: number; open: number; awaiting: number; resp: number; respN: number; shipped: number;
  arr: number; accounts: number;
  top: { shortId: string; title: string } | null;
};

/**
 * One row per product line, plus "No product line" when any request has
 * none. Uses every filter but the line itself. ARR at stake counts each
 * account once per line (open requests, merged duplicates included).
 */
export async function loadPortfolio(ctx: Ctx): Promise<LineRow[]> {
  const f = F(withScope(ctx, { line: null }));
  const cur = inRange(sql`b.created_at`, ctx.s.range.since, ctx.s.range.until);
  const data = await rows<Record<string, unknown>>(sql`
    with base as (
      select i.id, i.status, i.created_at, crumb_area_line(i.product_area_id) as line from items i where ${f}
    ),
    open_accts as (
      select distinct b.line, g.account_id from base b
      join items g on (g.id = b.id or g.merged_into_id = b.id)
      where ${loopOpenSql(sql`b.status`)}
    ),
    agg as (
      select b.line,
        count(*) filter (where ${cur})::int as n,
        count(*) filter (where ${loopOpenSql(sql`b.status`)})::int as open,
        count(*) filter (where ${loopOpenSql(sql`b.status`)} and fr.at is null)::int as awaiting,
        coalesce(percentile_cont(0.5) within group (order by extract(epoch from (fr.at - b.created_at))) filter (where ${cur} and fr.at is not null), 0)::float as resp,
        count(fr.at) filter (where ${cur})::int as resp_n,
        count(*) filter (where b.status = 'shipped' and ${inRange(sql`(select min(e.at) from status_events e where e.item_id = b.id and e.to_status = 'shipped')`, ctx.s.range.since, ctx.s.range.until)})::int as shipped
      from base b left join ${FIRST_REPLY} fr on fr.item_id = b.id
      group by b.line
    ),
    arr as (
      select o.line, crumb_accounts_arr(array_agg(o.account_id)) as arr, crumb_accounts_count(array_agg(o.account_id)) as accounts
      from open_accts o group by o.line
    ),
    top as (
      select distinct on (b.line) b.line, i.short_id, i.title from base b join items i on i.id = b.id
      where ${loopOpenSql(sql`b.status`)}
      order by b.line, ${ctx.hideArr ? sql`${itemReachSql(sql`b`)}` : sql`(select arr from crumb_item_impact(b.id))`} desc nulls last, i.created_at desc
    )
    select l.id, l.name, u.name as owner, l.position,
      coalesce(g.n, 0) as n, coalesce(g.open, 0) as open, coalesce(g.awaiting, 0) as awaiting, coalesce(g.resp, 0) as resp,
      coalesce(g.resp_n, 0) as resp_n, coalesce(g.shipped, 0) as shipped, coalesce(r.arr, 0) as arr, coalesce(r.accounts, 0) as accounts,
      t.short_id, t.title
    from product_lines l
    left join workspace_users u on u.id = l.owner_workspace_user_id
    left join agg g on g.line = l.id left join arr r on r.line = l.id left join top t on t.line = l.id
    where l.workspace_id = ${ctx.ws}::uuid
    union all
    select null, 'No product', null, 2147483647, g.n, g.open, g.awaiting, g.resp, g.resp_n, g.shipped,
      coalesce(r.arr, 0), coalesce(r.accounts, 0), t.short_id, t.title
    from agg g left join arr r on r.line is null left join top t on t.line is null
    where g.line is null and (g.n > 0 or g.open > 0)
    order by 4, 2`);
  return data.map(r => ({
    id: (r.id as string | null) ?? null, name: String(r.name), owner: (r.owner as string | null) ?? null,
    n: num(r.n), open: num(r.open), awaiting: num(r.awaiting), resp: num(r.resp), respN: num(r.resp_n), shipped: num(r.shipped),
    arr: num(r.arr), accounts: num(r.accounts),
    top: r.short_id ? { shortId: String(r.short_id), title: String(r.title) } : null,
  }));
}
