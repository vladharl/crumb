import "server-only";
import { and, eq, isNull, isNotNull } from "drizzle-orm";
import { db, items, accounts, initiatives, tags, itemTags, replies } from "@crumb/db";
import { CLOSED_STATUSES } from "@crumb/ui";

// Product areas: one per tag. Every request in an area rolls up into what's
// asked (open requests and the ARR behind them), what's planned (initiatives
// and their Now / Next / Later column) and what shipped. A request with no
// tag lands in "No area", so nothing drops off the map.

export const NO_AREA = "No area";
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
  /** The tag name, e.g. "Communication / Mail". */
  name: string;
  /** The part before " / ", or the name when there is none. */
  theme: string;
  /** The part after " / ", or the name when there is none. */
  label: string;
  open: number;
  byType: Record<string, number>;
  /** ARR of the distinct accounts with an open request here. */
  arrCents: number;
  accounts: number;
  /** Share of open-request ARR (per request) that sits in an active initiative, 0..1. */
  coverage: number;
  /** ARR of the distinct accounts with an open request that has no plan. */
  unplannedArrCents: number;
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

export const splitArea = (name: string) => {
  const i = name.indexOf(" / ");
  return i < 0 ? { theme: name, label: name } : { theme: name.slice(0, i).trim(), label: name.slice(i + 3).trim() };
};

export type Theme = Area & { areas: Area[] };

/** Areas grouped under their theme ("Theme / Area" tags). A theme carries the same rollup as an area. */
export async function loadAreaTree(workspaceId: string): Promise<Theme[]> {
  const [areas, themes] = await Promise.all([
    loadAreas(workspaceId),
    loadAreas(workspaceId, (name) => splitArea(name).theme),
  ]);
  return themes.map((t) => ({ ...t, areas: areas.filter((a) => a.theme === t.name) }));
}

export async function loadAreas(workspaceId: string, keyOf: (tag: string) => string = (n) => n): Promise<Area[]> {
  const now = Date.now();
  const [rows, tagRows, iniRows, vendorReplied] = await Promise.all([
    db.select({
      id: items.id, shortId: items.shortId, title: items.title, type: items.type, status: items.status,
      initiativeId: items.initiativeId, createdAt: items.createdAt, updatedAt: items.updatedAt,
      accountId: accounts.id, account: accounts.name, arrCents: accounts.arrCents,
    }).from(items)
      .innerJoin(accounts, eq(accounts.id, items.accountId))
      .where(and(eq(items.workspaceId, workspaceId), isNull(items.mergedIntoId))),
    db.select({ itemId: itemTags.itemId, name: tags.name })
      .from(itemTags).innerJoin(tags, eq(tags.id, itemTags.tagId))
      .where(eq(tags.workspaceId, workspaceId)),
    db.select({ id: initiatives.id, shortId: initiatives.shortId, name: initiatives.name, status: initiatives.status, column: initiatives.roadmapColumn })
      .from(initiatives).where(eq(initiatives.workspaceId, workspaceId)),
    db.selectDistinct({ itemId: replies.itemId }).from(replies)
      .innerJoin(items, eq(items.id, replies.itemId))
      .where(and(eq(items.workspaceId, workspaceId), isNotNull(replies.workspaceUserId), eq(replies.internal, false))),
  ]);

  const tagsOf = new Map<string, string[]>();
  for (const t of tagRows) tagsOf.set(t.itemId, [...(tagsOf.get(t.itemId) ?? []), t.name]);
  const ini = new Map(iniRows.map((r) => [r.id, r]));
  const answered = new Set(vendorReplied.map((r) => r.itemId));

  type Acc = Area & { _accounts: Map<string, number>; _ini: Map<string, AreaInitiative>; _covered: number; _weight: number; _gapAccounts: Map<string, number>; _stageAccounts: Record<string, Map<string, number>> };
  const byArea = new Map<string, Acc>();
  const area = (name: string): Acc => {
    let a = byArea.get(name);
    if (!a) {
      a = {
        name, ...splitArea(name), open: 0, byType: {}, arrCents: 0, accounts: 0, coverage: 0, unplannedArrCents: 0,
        unanswered: 0, newRecent: 0, shipped90: 0, trend: Array(WEEKS).fill(0),
        stages: Object.fromEntries(STAGES.map((s) => [s, { n: 0, arrCents: 0 }])) as Area["stages"],
        initiatives: [], unplanned: [],
        _accounts: new Map(), _ini: new Map(), _covered: 0, _weight: 0, _gapAccounts: new Map(), _stageAccounts: Object.fromEntries(STAGES.map((st) => [st, new Map()])),
      };
      byArea.set(name, a);
    }
    return a;
  };

  for (const r of rows) {
    const i = r.initiativeId ? ini.get(r.initiativeId) ?? null : null;
    const stage = stageOf(r.status, i);
    const arr = r.arrCents ?? 0;
    const ageDays = (now - r.createdAt.getTime()) / DAY;
    for (const name of new Set((tagsOf.get(r.id) ?? [NO_AREA]).map(keyOf))) {
      const a = area(name);
      const week = WEEKS - 1 - Math.floor(ageDays / 7);
      if (week >= 0) a.trend[week]! += 1;
      if (ageDays <= 14) a.newRecent += 1;
      if (stage === "shipped" && now - r.updatedAt.getTime() <= 90 * DAY) a.shipped90 += 1;
      if (i) {
        const ai = a._ini.get(i.id) ?? { id: i.id, shortId: i.shortId, name: i.name, status: i.status, column: i.column, open: 0, arrCents: 0 };
        a._ini.set(i.id, ai);
        if (stage && stage !== "shipped") { ai.open += 1; ai.arrCents += arr; }
      }
      if (!stage) continue;
      a.stages[stage].n += 1;
      a._stageAccounts[stage]!.set(r.accountId, arr);
      if (stage === "shipped") continue;
      a.open += 1;
      a.byType[r.type] = (a.byType[r.type] ?? 0) + 1;
      a._accounts.set(r.accountId, arr);
      a._weight += arr || 1;
      if (stage !== "unplanned") a._covered += arr || 1;
      if (!answered.has(r.id)) a.unanswered += 1;
      if (stage === "unplanned") {
        a._gapAccounts.set(r.accountId, arr);
        a.unplanned.push({ shortId: r.shortId, title: r.title, type: r.type, status: r.status, account: r.account, arrCents: arr, ageDays: Math.round(ageDays), answered: answered.has(r.id) });
      }
    }
  }

  const colRank: Record<string, number> = { now: 0, next: 1, later: 2 };
  return [...byArea.values()].map((a) => {
    const { _accounts, _ini, _covered, _weight, _gapAccounts, _stageAccounts, ...rest } = a;
    const sum = (m: Map<string, number>) => [...m.values()].reduce((t, v) => t + v, 0);
    for (const st of STAGES) rest.stages[st].arrCents = sum(_stageAccounts[st]!);
    return {
      ...rest,
      accounts: _accounts.size,
      arrCents: [..._accounts.values()].reduce((s, v) => s + v, 0),
      coverage: _weight ? _covered / _weight : 0,
      unplannedArrCents: [..._gapAccounts.values()].reduce((s, v) => s + v, 0),
      initiatives: [..._ini.values()].sort((x, y) =>
        (x.status === "shipped" ? 9 : colRank[x.column ?? ""] ?? 3) - (y.status === "shipped" ? 9 : colRank[y.column ?? ""] ?? 3)),
      unplanned: rest.unplanned.sort((x, y) => y.arrCents - x.arrCents),
    };
  }).sort((x, y) => y.arrCents - x.arrCents || y.open - x.open);
}
