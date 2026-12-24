import "server-only";
import { and, asc, eq, isNull, isNotNull, max, min, sql } from "drizzle-orm";
import { accountFiltersSql } from "./account-filters-sql";
import type { AccountFilters } from "./account-filters";
import { arrSums } from "./arr-sum";
import { db, items, accounts, initiatives, replies, productAreas, statusEvents, type ProductArea, workspaceUsers } from "@crumb/db";
import { CLOSED_STATUSES, OPEN_STATUSES } from "@crumb/ui";

// Rollups over the product map (themes → areas → sub-areas): what's asked (open requests
// and the ARR behind them), what's planned (initiatives and their Now / Next /
// Later column) and what shipped.

const DAY = 86_400_000;
const WEEKS = 8;

export type Stage = "unplanned" | "later" | "next" | "now" | "shipped";
export const STAGES: Stage[] = ["unplanned", "later", "next", "now", "shipped"];

export type AreaInitiative = {
  id: string; shortId: string; name: string; status: string;
  column: string | null; open: number; arrCents: number;
};

export type AreaAsk = {
  shortId: string; title: string; type: string; status: string;
  account: string; arrCents: number; ageDays: number; answered: boolean;
};

export type Area = {
  /** The node id: the stable key for links. */
  name: string;
  /** The theme this node sits under (its own name for a theme). */
  theme: string;
  /** The node name. */
  label: string;
  /** 0 for a theme, 1 for an area, 2 for a sub-area. */
  depth: number;
  /** The names from the theme down to this node, joined with " / ". */
  path: string;
  /** Sub-areas (areas only; empty otherwise). */
  subs: Area[];
  /** The teammate who owns this node (workspace_users.id), and their name. */
  ownerId: string | null;
  owner: string | null;
  /** Requests counted: open ones, or those in the status filter when one is set. */
  open: number;
  byType: Record<string, number>;
  /** ARR of the customers with an open request here, each company once (lib/arr-sum). */
  arrCents: number;
  accounts: number;
  /** Share of open-request ARR (per request) that sits in an active initiative, 0..1. */
  coverage: number;
  /** Share of open requests (by count) that sit in an active initiative, 0..1. */
  coverageCount: number;
  /** ARR of the distinct accounts with an open request that has no plan. */
  unplannedArrCents: number;
  /** The same for requests placed on this node itself, not on one below it. */
  ownUnplannedArrCents: number;
  unanswered: number;
  newRecent: number;
  shipped90: number;
  /** Requests per week, oldest first. */
  trend: number[];
  stages: Record<Stage, { n: number; arrCents: number }>;
  initiatives: AreaInitiative[];
  /** Open requests with no initiative, biggest ARR first. */
  unplanned: AreaAsk[];
};

function stageOf(status: string, ini: { status: string; column: string | null } | null): Stage | null {
  if (status === "shipped") return "shipped";
  if (CLOSED_STATUSES.has(status)) return null;
  if (!ini || ini.status === "parked") return "unplanned";
  if (ini.status === "in_progress" || ini.column === "now") return "now";
  if (ini.column === "next") return "next";
  return "later";
}

/** How many unplaced requests the map lists for placing by hand. */
const UNPLACED_LIST = 50;

export type Theme = Area & { areas: Area[] };
export type AreaTree = {
  themes: Theme[]; unplaced: number; nodes: ProductArea[];
  /** The open requests not on the map, newest first (at most UNPLACED_LIST). */
  unplacedItems: Array<{ shortId: string; title: string }>;
  /** Requests on the map per status, before the status filter. */
  statusCounts: Record<string, number>;
};

/** The statuses the map counts when no filter is set: every open status. */
export const DEFAULT_MAP_STATUSES: ReadonlySet<string> = OPEN_STATUSES;

/**
 * The product map with a rollup on every node. A request counts for the
 * node it is placed on and every node above it: a sub-area's request counts
 * for its area and its theme too. `name` is the node id (the stable key for links); `label` and
 * `theme` are what people read.
 *
 * With no `statuses`, the rollup counts open requests and the stages show the
 * whole pipeline, shipped included. With `statuses`, only requests in those
 * statuses count anywhere (a shipped request then counts like an open one).
 * `since` / `until` keep only requests whose status last changed in that
 * window (until is exclusive). The "not on the map" count ignores both.
 */
export async function loadAreaTree(
  workspaceId: string,
  opts: { statuses?: ReadonlySet<string>; since?: Date; until?: Date; acct?: AccountFilters } = {},
): Promise<AreaTree> {
  const filter = opts.statuses;
  const { since, until } = opts;
  const counted = filter ?? DEFAULT_MAP_STATUSES;
  const now = Date.now();
  const [nodes, rows, iniRows, vendorReplied, lastStatus, members, accts, merged, shippedRows] = await Promise.all([
    db.select().from(productAreas).where(eq(productAreas.workspaceId, workspaceId)).orderBy(asc(productAreas.position), asc(productAreas.createdAt)),
    db.select({
      id: items.id, shortId: items.shortId, title: items.title, type: items.type, status: items.status,
      initiativeId: items.initiativeId, productAreaId: items.productAreaId, createdAt: items.createdAt,
      accountId: accounts.id, account: accounts.name, arrCents: accounts.arrCents,
    }).from(items)
      .innerJoin(accounts, eq(accounts.id, items.accountId))
      .where(and(eq(items.workspaceId, workspaceId), isNull(items.mergedIntoId),
        ...(opts.acct ? accountFiltersSql(opts.acct, sql`${accounts.arrCents}`, sql`(${accounts.customValues} || ${items.customValues})`, sql`${items.submitterId}`) : []))),
    db.select({ id: initiatives.id, shortId: initiatives.shortId, name: initiatives.name, status: initiatives.status, column: initiatives.roadmapColumn })
      .from(initiatives).where(eq(initiatives.workspaceId, workspaceId)),
    db.selectDistinct({ itemId: replies.itemId }).from(replies)
      .innerJoin(items, eq(items.id, replies.itemId))
      .where(and(eq(items.workspaceId, workspaceId), isNotNull(replies.workspaceUserId), eq(replies.internal, false))),
    // When each request's status last changed (its creation counts as the first).
    since || until
      ? db.select({ itemId: statusEvents.itemId, at: max(statusEvents.at) }).from(statusEvents)
        .innerJoin(items, eq(items.id, statusEvents.itemId))
        .where(eq(items.workspaceId, workspaceId)).groupBy(statusEvents.itemId)
      : Promise.resolve([]),
    db.select({ id: workspaceUsers.id, name: workspaceUsers.name }).from(workspaceUsers).where(eq(workspaceUsers.workspaceId, workspaceId)),
    db.select({ id: accounts.id, arrCents: accounts.arrCents, level: accounts.level, parentId: accounts.parentAccountId }).from(accounts).where(eq(accounts.workspaceId, workspaceId)),
    // The customers of requests merged into another one ask for that one.
    db.select({ into: items.mergedIntoId, accountId: items.accountId }).from(items).where(and(eq(items.workspaceId, workspaceId), isNotNull(items.mergedIntoId))),
    db.select({ itemId: statusEvents.itemId, at: min(statusEvents.at) }).from(statusEvents)
      .innerJoin(items, eq(items.id, statusEvents.itemId))
      .where(and(eq(items.workspaceId, workspaceId), eq(statusEvents.toStatus, "shipped"))).groupBy(statusEvents.itemId),
  ]);
  const { arr: arrOf, count: customersIn } = arrSums(accts);
  const alsoAsked = new Map<string, string[]>();
  for (const m of merged) alsoAsked.set(m.into!, [...(alsoAsked.get(m.into!) ?? []), m.accountId]);
  const shippedAt = new Map(shippedRows.map((r) => [r.itemId, r.at]));
  const ownerName = new Map(members.map((m) => [m.id, m.name]));
  const statusAt = new Map(lastStatus.map((r) => [r.itemId, r.at]));
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  // The node and its ancestors, nearest first (bounded, in case of a cycle).
  const chain = (n: ProductArea): ProductArea[] => {
    const out = [n];
    let cur = n;
    while (cur.parentId && out.length < 3) {
      const p = nodeById.get(cur.parentId);
      if (!p || out.includes(p)) break;
      out.push(p); cur = p;
    }
    return out;
  };
  const themeOf = (n: ProductArea) => chain(n).at(-1)!;
  const keysOf = (r: { productAreaId: string | null }): string[] => {
    const n = r.productAreaId ? nodeById.get(r.productAreaId) : undefined;
    return n ? chain(n).map((x) => x.id) : [];
  };
  const ini = new Map(iniRows.map((r) => [r.id, r]));
  const answered = new Set(vendorReplied.map((r) => r.itemId));

  type Acc = Area & { _accounts: Set<string>; _ini: Map<string, AreaInitiative & { _accounts: Set<string> }>; _covered: number; _weight: number; _coveredN: number; _gapAccounts: Set<string>; _ownGapAccounts: Set<string>; _stageAccounts: Record<string, Set<string>> };
  const byArea = new Map<string, Acc>();
  const area = (name: string): Acc => {
    let a = byArea.get(name);
    if (!a) {
      const n = nodeById.get(name)!;
      a = {
        name, theme: themeOf(n).name, label: n.name, depth: chain(n).length - 1, path: chain(n).reverse().map((x) => x.name).join(" / "), subs: [], ownerId: n.ownerWorkspaceUserId, owner: n.ownerWorkspaceUserId ? ownerName.get(n.ownerWorkspaceUserId) ?? null : null, open: 0, byType: {}, arrCents: 0, accounts: 0, coverage: 0, coverageCount: 0, unplannedArrCents: 0, ownUnplannedArrCents: 0,
        unanswered: 0, newRecent: 0, shipped90: 0, trend: Array(WEEKS).fill(0),
        stages: Object.fromEntries(STAGES.map((s) => [s, { n: 0, arrCents: 0 }])) as Area["stages"],
        initiatives: [], unplanned: [],
        _accounts: new Set(), _ini: new Map(), _covered: 0, _weight: 0, _coveredN: 0, _gapAccounts: new Set(), _ownGapAccounts: new Set(), _stageAccounts: Object.fromEntries(STAGES.map((st) => [st, new Set()])),
      };
      byArea.set(name, a);
    }
    return a;
  };

  let unplaced = 0;
  const unplacedRows: Array<{ shortId: string; title: string; at: number }> = [];
  const statusCounts: Record<string, number> = {};
  for (const n of nodes) area(n.id);
  for (const r of rows) {
    const i = r.initiativeId ? ini.get(r.initiativeId) ?? null : null;
    const stage = stageOf(r.status, i);
    const askers = [r.accountId, ...(alsoAsked.get(r.id) ?? [])];
    const addTo = (set: Set<string>) => { for (const id of askers) set.add(id); };
    const ageDays = (now - r.createdAt.getTime()) / DAY;
    const keys = keysOf(r);
    if (!keys.length && stage && stage !== "shipped") {
      unplaced += 1;
      unplacedRows.push({ shortId: r.shortId, title: r.title, at: r.createdAt.getTime() });
    }
    if (since || until) {
      const at = (statusAt.get(r.id) ?? r.createdAt).getTime();
      if ((since && at < since.getTime()) || (until && at >= until.getTime())) continue;
    }
    if (keys.length) statusCounts[r.status] = (statusCounts[r.status] ?? 0) + 1;
    if (filter && !filter.has(r.status)) continue;
    const counts = counted.has(r.status);
    const weight = keys.length && counts ? arrOf(askers) || 1 : 0;
    const shipped = shippedAt.get(r.id);
    for (const name of keys) {
      const a = area(name);
      const week = WEEKS - 1 - Math.floor(ageDays / 7);
      if (week >= 0) a.trend[week]! += 1;
      if (ageDays <= 14) a.newRecent += 1;
      if (stage === "shipped" && shipped && now - shipped.getTime() <= 90 * DAY) a.shipped90 += 1;
      if (i) {
        const ai = a._ini.get(i.id) ?? { id: i.id, shortId: i.shortId, name: i.name, status: i.status, column: i.column, open: 0, arrCents: 0, _accounts: new Set<string>() };
        a._ini.set(i.id, ai);
        if (counts) { ai.open += 1; addTo(ai._accounts); }
      }
      if (stage) {
        a.stages[stage].n += 1;
        addTo(a._stageAccounts[stage]!);
      }
      if (!counts) continue;
      a.open += 1;
      a.byType[r.type] = (a.byType[r.type] ?? 0) + 1;
      addTo(a._accounts);
      a._weight += weight;
      // Planned: the request has a live plan, or already shipped.
      if (stage && stage !== "unplanned") { a._covered += weight; a._coveredN += 1; }
      if (!answered.has(r.id)) a.unanswered += 1;
      if (stage === "unplanned") {
        addTo(a._gapAccounts);
        if (name === keys[0]) addTo(a._ownGapAccounts);
        a.unplanned.push({ shortId: r.shortId, title: r.title, type: r.type, status: r.status, account: r.account, arrCents: r.arrCents ?? 0, ageDays: Math.round(ageDays), answered: answered.has(r.id) });
      }
    }
  }

  const colRank: Record<string, number> = { now: 0, next: 1, later: 2 };
  const rolled = new Map([...byArea.values()].map((a) => {
    const { _accounts, _ini, _covered, _weight, _coveredN, _gapAccounts, _ownGapAccounts, _stageAccounts, ...rest } = a;
    for (const st of STAGES) rest.stages[st].arrCents = arrOf(_stageAccounts[st]!);
    return {
      ...rest,
      accounts: customersIn(_accounts),
      arrCents: arrOf(_accounts),
      coverage: _weight ? _covered / _weight : 0,
      coverageCount: rest.open ? _coveredN / rest.open : 0,
      unplannedArrCents: arrOf(_gapAccounts),
      ownUnplannedArrCents: arrOf(_ownGapAccounts),
      initiatives: [..._ini.values()].map(({ _accounts: who, ...i }) => ({ ...i, arrCents: arrOf(who) })).sort((x, y) =>
        (x.status === "shipped" ? 9 : colRank[x.column ?? ""] ?? 3) - (y.status === "shipped" ? 9 : colRank[y.column ?? ""] ?? 3)),
      unplanned: rest.unplanned.sort((x, y) => y.arrCents - x.arrCents),
    };
  }).map((a) => [a.name, a] as const));
  const themes: Theme[] = nodes.filter((n) => !n.parentId).map((t) => ({
    ...rolled.get(t.id)!,
    areas: nodes.filter((n) => n.parentId === t.id).map((n) => ({
      ...rolled.get(n.id)!,
      subs: nodes.filter((c) => c.parentId === n.id).map((c) => rolled.get(c.id)!),
    })),
  }));
  const unplacedItems = unplacedRows
    .sort((a, b) => b.at - a.at).slice(0, UNPLACED_LIST).map(({ shortId, title }) => ({ shortId, title }));
  return { themes, unplaced, unplacedItems, nodes, statusCounts };
}
