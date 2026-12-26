import { STATUS_LABELS, statusLabel } from "@crumb/ui";
import { matchesTerms, splitTerms } from "@/lib/fuzzy";
import { engDoneUntold, loopTurn, waitingDays, waitingSince } from "@/lib/loop";
import { byPriorityDesc, priority } from "@/lib/priority";
import { compileFormula, evaluate, scoreInputs } from "@/lib/scoring";
import type { ClientScoring } from "@/lib/scoring-config";
import { active, type Field } from "@/lib/views/query";
import { sortValue, type Column } from "./columns";
import type { InboxRow } from "./InboxTable";
import {
  TYPE_OPTIONS, inTab, matchesFilter, ownedBy, readFilters, rowDueMs, shownTab, viewQuery,
  type GroupMode, type InboxFilters, type SortMode, type Tab,
} from "./view-query";

// What the inbox shows for a view: which rows, in what order, and every number
// around them. One pure function, run in two places. A small workspace sends
// all its rows, so the browser runs it and a filter answers on the same frame.
// Past SEND_ALL requests (load.ts) the server runs it over a light copy of every
// row and sends the first page with the numbers.

/** Rows in the first page, and in each step of a small inbox. */
export const PAGE = 60;

/** What a view reads of a row. The rest of InboxRow is only shown. */
export type ViewRow = Pick<InboxRow,
  | "id" | "shortId" | "title" | "searchText" | "type" | "status" | "tags" | "assigneeId" | "queueId" | "lane" | "lineId" | "replyDueAtIso" | "targetHours"
  | "createdAtIso" | "accountId" | "accountName" | "mergedAccounts" | "accountArrCents" | "accountFields" | "itemFields" | "cohorts"
  | "arrAtStakeCents" | "reachAccounts" | "pipeline" | "lastReplySide" | "lastExternalReplyAtIso" | "vendorReplied"
  | "externalProvider" | "externalStatus" | "externalSyncedAtIso" | "lastNotifiedAtIso" | "initiativeId" | "aiSeverity" | "mergedIntoId">;

/** What a bulk action needs of a selected row that isn't on the page. */
export type PickedRow = Pick<InboxRow, "id" | "shortId" | "title" | "status" | "assigneeId" | "initiativeId" | "mergedIntoId" | "mergedCount" | "source">;

/** What stays the same from view to view. */
export type Setup = {
  /** Every field the filter can ask, the ARR one included. */
  fields: Field[];
  scoring: ClientScoring | null;
  /** Every column the table can show (columns.ts). */
  columns: Column[];
  /** The role can't see ARR: amounts are stand-ins, so nothing ranks or filters by them. */
  arrHidden: boolean;
  /** The workspace has CRM deals or renewal dates. */
  pipelineOn: boolean;
  meId: string;
  people: ReadonlyArray<{ id: string; name: string }>;
};

/** One look at the inbox. */
export type Ask = {
  filters: InboxFilters;
  query: string;
  /** Merged duplicates too. */
  merged: boolean;
  /** A saved view is open. */
  saved: boolean;
};

/** Counts by name, so two sets can be added and subtracted. */
export type Stats = Record<string, number>;

/** The rows the server sent: all of them, or the first `take` of the view `key` asks for. */
export type InboxPage<R = InboxRow> =
  | { all: true; rows: R[] }
  | { all: false; rows: R[]; stats: Stats; key: string; take: number };

/** An Ask as one string: the page's query, plus what the URL doesn't hold. */
export function askKey(params: URLSearchParams, merged: boolean, saved: boolean): string {
  const p = new URLSearchParams(viewQuery(params));
  // Which columns show changes nothing about the rows.
  p.delete("cols");
  if (merged) p.set("merged", "1");
  if (saved) p.set("saved", "1");
  return p.toString();
}
export function readAsk(key: string | URLSearchParams): Ask {
  const p = new URLSearchParams(key);
  return { filters: readFilters(p), query: (p.get("q") ?? "").trim(), merged: p.get("merged") === "1", saved: p.get("saved") === "1" };
}

/** The sort a view gets. A column's needs the column: without ARR there is no ranking by an amount, and a score needs a formula. */
export function shownSort(sort: SortMode, s: Pick<Setup, "arrHidden" | "columns">): SortMode {
  if (sort === "revenue") return s.arrHidden ? "newest" : sort;
  return s.columns.some(c => c.sort === sort) ? sort : "newest";
}

/** The workspace's own score of a row (lib/scoring), or null when none is set. */
export function scorer(scoring: ClientScoring | null, nowMs: number): ((r: ViewRow) => number) | null {
  const compiled = scoring && compileFormula(scoring.formula);
  if (!compiled?.ok) return null;
  return r => evaluate(compiled.tree, scoreInputs(r, loopTurn(r) === "yours" ? waitingDays(waitingSince(r), nowMs) : 0, scoring!.fields, nowMs));
}

export const typeLabel = (t: string) => TYPE_OPTIONS.find(o => o.value === t)?.label ?? t;

/** Which group a row is in, and the group's name. */
export function groupOf(r: ViewRow, by: Exclude<GroupMode, "none">, people: Setup["people"]): [key: string, label: string] {
  switch (by) {
    case "owner": return [r.assigneeId ?? "", people.find(p => p.id === r.assigneeId)?.name ?? "Nobody yet"];
    case "customer": return [r.accountId, r.accountName];
    case "status": return [r.status, statusLabel(r.status)];
    case "type": return [r.type, typeLabel(r.type)];
  }
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function sorted<R extends ViewRow>(rows: R[], tab: Tab, sort: SortMode, reverse: boolean, s: Setup, nowMs: number): R[] {
  // "By revenue" is an explicit choice that overrides every tab's default
  // order: rank by the ARR-at-stake composite (revenue-dominant, ties broken
  // by reach/severity/wait, then newest).
  // "By pipeline": open pipeline first, then won, then the revenue composite.
  if (sort === "revenue" || (sort === "pipeline" && !reverse)) {
    const rank = rows.map(r => ({ r, p: { ...priority(r, nowMs), createdAtIso: r.createdAtIso } }));
    rank.sort((a, b) => (sort === "pipeline"
      ? b.r.pipeline.pipelineOpenArrCents - a.r.pipeline.pipelineOpenArrCents || b.r.pipeline.pipelineWonArrCents - a.r.pipeline.pipelineWonArrCents
      : 0) || byPriorityDesc(a.p, b.p));
    return rank.map(x => x.r);
  }
  // By a column: the highest first, a renewal the soonest first, or the other
  // way around. Rows with nothing in it go last either way.
  if (sort !== "newest") {
    const score = sort === "score" ? scorer(s.scoring, nowMs) : null;
    const up = (sort === "renewal") !== reverse ? 1 : -1;
    const rank = rows.map(r => ({ r, n: sortValue(r, sort, score) }));
    return rank.sort((a, b) => (a.n === null || b.n === null ? Number(a.n === null) - Number(b.n === null) : (a.n - b.n) * up)
      || compare(b.r.createdAtIso, a.r.createdAtIso)).map(x => x.r);
  }
  // Newest sort: "To answer" is a queue (the answer that is due first, then the
  // longest wait), and yours come before the ones nobody has taken. Other tabs
  // keep the newest-first order they came in.
  if (tab === "yours" || tab === "others") {
    const rank = rows.map(r => ({ r, free: Number(!r.assigneeId), due: rowDueMs(r) ?? Number.MAX_VALUE, since: waitingSince(r) }));
    return rank.sort((a, b) => a.free - b.free || a.due - b.due || compare(a.since, b.since)).map(x => x.r);
  }
  return rows;
}

function grouped<R extends ViewRow>(rows: R[], by: GroupMode, people: Setup["people"], stats: Stats): R[] {
  if (by === "none") return rows;
  const groups = new Map<string, { label: string; rows: R[] }>();
  for (const r of rows) {
    const [key, label] = groupOf(r, by, people);
    const g = groups.get(key);
    if (g) g.rows.push(r);
    else groups.set(key, { label, rows: [r] });
  }
  for (const [key, g] of groups) stats[`group.${key}`] = g.rows.length;
  // Customers stay in the order of the list, so whoever is due first leads.
  const rank = by === "status" ? Object.keys(STATUS_LABELS) : TYPE_OPTIONS.map(t => t.value);
  return [...groups].sort(([a, x], [b, y]) =>
    by === "customer" ? 0
    : by === "owner" ? Number(!a) - Number(!b) || x.label.localeCompare(y.label)
    : rank.indexOf(a) - rank.indexOf(b)).flatMap(([, g]) => g.rows);
}

/**
 * The rows of a view in order, and the counts around them. `rows` come newest
 * first. `found` says whether a row matches the search; left out, the search
 * runs over the rows' own text.
 */
export function viewOf<R extends ViewRow>(rows: readonly R[], s: Setup, ask: Ask, nowMs: number, found?: (r: R) => boolean): { rows: R[]; stats: Stats } {
  const { filters } = ask;
  const tab = shownTab(filters, s.meId);
  const filter = active(filters.q, s.fields, s.arrHidden).q;
  // Fuzzy, multi-term search across the whole item, with typo tolerance
  // (lib/fuzzy). Terms split once here, not per row.
  const terms = found ? [] : splitTerms(ask.query);
  const stats: Stats = {};
  const add = (key: string) => { stats[key] = (stats[key] ?? 0) + 1; };

  const out: R[] = [];
  for (const r of rows) {
    add("total");
    if (r.mergedIntoId !== null) add("merged");
    // Merged duplicates live under the request they were merged into.
    if (r.mergedIntoId !== null && !ask.merged) continue;
    const turn = loopTurn(r);
    const late = turn === "yours" && (rowDueMs(r) ?? Infinity) <= nowMs;
    // The filter and the search narrow the table before the tabs bucket it, so
    // every count answers for what's shown.
    const inFilter = matchesFilter(r, filter, s.fields, s.meId, nowMs) && (found ? found(r) : terms.length === 0 || matchesTerms(terms, r.searchText));
    if (inFilter && turn !== "closed") {
      // Who has what: one line per person in the owner menu.
      add(`own.${r.assigneeId ?? ""}.open`);
      if (turn === "yours") add(`own.${r.assigneeId ?? ""}.answer`);
      if (late) add(`own.${r.assigneeId ?? ""}.late`);
    }
    const scoped = inFilter && ownedBy(r, filters.assignee, s.meId);
    // Picking a tab from a saved view leaves the view, so they count what is there then.
    if (scoped || ask.saved) {
      add("tab.all");
      add(`tab.${inTab(r, "others", s.meId) ? "others" : turn}`);
      if (inTab(r, "mine", s.meId)) add("tab.mine");
      if (engDoneUntold(r)) add("tab.eng-done");
    }
    if (!scoped) continue;
    add("scoped");
    if (inTab(r, "yours", s.meId)) {
      add("answer");
      if (!r.assigneeId) add("answer.free");
      if (late) add("answer.late");
    }
    if (inTab(r, tab, s.meId)) {
      add("shown");
      if (!r.assigneeId) add("shown.free");
      out.push(r);
    }
  }
  return { rows: grouped(sorted(out, tab, shownSort(filters.sort, s), filters.reverse, s, nowMs), filters.group, s.people, stats), stats };
}

/** `stats` after its rows went from what `was` counted to what `now` counts. */
export function moved(stats: Stats, was: Stats, now: Stats): Stats {
  const out = { ...stats };
  for (const k of Object.keys(was)) out[k] = (out[k] ?? 0) - was[k]!;
  for (const k of Object.keys(now)) out[k] = (out[k] ?? 0) + now[k]!;
  return out;
}
