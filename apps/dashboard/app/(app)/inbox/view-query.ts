import { STATUS_LABELS } from "@crumb/ui";
import { engDoneUntold, loopTurn, waitingSince } from "@/lib/loop";
import { LANES } from "@/lib/flow/decide";
import { LANE_NAME } from "@/lib/flow/place";
import { answerDueMs } from "@/lib/reply-due";
import type { FieldDef } from "@/lib/custom-fields";
import type { ViewRow } from "./view";
import { CLOSE_WINDOWS, PIPELINE_FILTERS, RENEW_WINDOWS } from "@/lib/pipeline";
import { ARR_BANDS, NOT_SET, readAccountFilters } from "@/lib/account-filters";
import { EMPTY, ME, NONE, matches, parseFilter, writeFilter, type Cond, type Field, type Query, type Read } from "@/lib/views/query";

// The inbox's working view lives in the URL, so a link or Back lands on the
// same rows: the tab, the owner, the sort, the grouping, the columns, the filter (`f`,
// lib/views/query) and the search (`q`, kept by the table as you type). Saved
// views store the canonical string. Pure, so the parsing and the row filters
// are unit-tested.
//
// Links from other pages, emails and older saved views name one value per
// filter instead (`status=open&account=…`). They still open: readFilters turns
// them into the same conditions, and the next change writes `f`.

export type Tab = "yours" | "others" | "waiting" | "closed" | "mine" | "all" | "eng-done";
/** "newest" and "revenue" are orders of their own. The rest are a column's (columns.ts), `cf.<id>` a field of the workspace. */
export type SortMode = "newest" | "revenue" | "arr" | "score" | "pipeline" | "reach" | "renewal" | `cf.${string}`;
export type GroupMode = "none" | "owner" | "customer" | "status" | "type";

export const INITIATIVE_NONE = NONE;
export const ASSIGNEE_ME = ME;
export const ASSIGNEE_NONE = "none";

export type InboxFilters = {
  tab: Tab;
  sort: SortMode;
  /** A column's sort the other way around. */
  reverse: boolean;
  group: GroupMode;
  /** Ids of the columns to show, or null for the usual ones. */
  cols: string[] | null;
  assignee: string | null;   // ASSIGNEE_ME, ASSIGNEE_NONE or a member id
  q: Query;
};

/** Every filter off. */
export const NO_FILTERS: InboxFilters = { tab: "yours", sort: "newest", reverse: false, group: "none", cols: null, assignee: null, q: EMPTY };

/** The columns the table has until someone picks others. */
export const DEFAULT_COLUMNS: readonly string[] = ["customer", "item", "status", "owner", "due"];
const COLUMN_IDS = ["customer", "arr", "score", "pipeline", "reach", "item", "type", "severity", "status", "owner", "team", "product", "tags", "renewal", "created", "due"];
const OWN_FIELD = /^cf\.[\w-]{1,64}$/;

/** Picked columns in one order, or null when they are the usual ones. */
export function cleanColumns(ids: readonly string[]): string[] | null {
  const own = [...new Set(ids.filter(id => OWN_FIELD.test(id)))].sort().slice(0, 100);
  const out = [...COLUMN_IDS.filter(id => ids.includes(id)), ...own];
  return out.join() === DEFAULT_COLUMNS.join() ? null : out;
}
/** `cols=customer arr`, or `cols=none` for the request alone. */
const readColumns = (v: string | null) => (!v ? null : v === "none" ? [] : (c => (c?.length ? c : null))(cleanColumns(v.split(" "))));

export const GROUP_OPTIONS: ReadonlyArray<{ value: GroupMode; label: string }> = [
  { value: "none", label: "Nothing" }, { value: "owner", label: "Owner" }, { value: "customer", label: "Customer" }, { value: "status", label: "Status" }, { value: "type", label: "Type" },
];
export const TYPE_OPTIONS = [
  { value: "bug", label: "Bug" },
  { value: "idea", label: "Idea" },
  { value: "question", label: "Question" },
];

const TABS: ReadonlySet<string> = new Set<Tab>(["yours", "others", "waiting", "closed", "mine", "all", "eng-done"]);
const SORTS: ReadonlySet<string> = new Set<SortMode>(["newest", "revenue", "arr", "score", "pipeline", "reach", "renewal"]);
/** Sorts that can be turned around. */
export const isColumnSort = (s: SortMode) => s !== "newest" && s !== "revenue";
const readSort = (v: string | null) => ((v && OWN_FIELD.test(v) ? v : pick(v, SORTS)) ?? "newest") as SortMode;
const GROUPS: ReadonlySet<string> = new Set(GROUP_OPTIONS.map(g => g.value));
const PIPES: ReadonlySet<string> = new Set(PIPELINE_FILTERS.map(f => f.value));
const CLOSES: ReadonlySet<string> = new Set(CLOSE_WINDOWS.map(f => f.value));
const RENEWS: ReadonlySet<string> = new Set(RENEW_WINDOWS.map(f => f.value));
const STATUSES: ReadonlySet<string> = new Set(Object.keys(STATUS_LABELS));
const TYPES: ReadonlySet<string> = new Set(TYPE_OPTIONS.map(t => t.value));
const LANE_KEYS: ReadonlySet<string> = new Set(LANES);
const ONE_VALUE = ["status", "type", "account", "initiative", "queue", "lane", "line", "pipe", "closes", "renews", "arr", "cohort"] as const;

// Ids are uuids; anything longer is junk from a hand-edited URL.
const idParam = (v: string | null) => (v && v.length <= 64 ? v : null);
const pick = (v: string | null, allowed: ReadonlySet<string>) => (v && allowed.has(v) ? v : null);

/** The one-value filters of a link, as conditions that must all hold. */
function linked(p: URLSearchParams): Cond[] {
  const out: Cond[] = [];
  const is = (f: string, v: string | null) => { if (v) out.push({ f, op: "is", v: [v] }); };
  is("status", pick(p.get("status"), STATUSES));
  is("type", pick(p.get("type"), TYPES));
  is("customer", idParam(p.get("account")));
  is("item", idParam(p.get("initiative")));
  is("product", idParam(p.get("line")));
  is("team", idParam(p.get("queue")));
  is("lane", pick(p.get("lane"), LANE_KEYS));
  const acct = readAccountFilters(p);
  const band = ARR_BANDS.find(b => b.value === acct.arr);
  if (band?.min) out.push({ f: "arr", op: "min", v: band.min / 100 });
  if (band && band.max !== Infinity) out.push({ f: "arr", op: "under", v: band.max / 100 });
  const pipe = pick(p.get("pipe"), PIPES);
  is("deals", pipe === "none" ? NONE : pipe);
  const within = (f: string, v: string | null) => { if (v) out.push({ f, op: "in", v: Number(v) }); };
  within("closes", pick(p.get("closes"), CLOSES));
  within("renewal", pick(p.get("renews"), RENEWS));
  is("cohort", acct.cohort ?? null);
  for (const [id, v] of Object.entries(acct.fields)) is(`cf.${id}`, v);
  return out;
}

export function readFilters(p: URLSearchParams): InboxFilters {
  const f = parseFilter(p.get("f"));
  const of = f.of.length ? [] : linked(p);
  const sort = readSort(p.get("sort"));
  return {
    tab: (pick(p.get("tab"), TABS) ?? "yours") as Tab,
    sort,
    reverse: isColumnSort(sort) && p.get("rev") === "1",
    group: (pick(p.get("group"), GROUPS) ?? "none") as GroupMode,
    cols: readColumns(p.get("cols")),
    assignee: idParam(p.get("assignee")),
    q: of.length ? { join: "and", of } : f,
  };
}

/** `params` with the filters written in, defaults left out. Anything else in it (the search, compose=1) is kept. */
export function withFilters(params: URLSearchParams, f: InboxFilters): URLSearchParams {
  const out = new URLSearchParams(params);
  for (const k of [...out.keys()]) if (k.startsWith("cf.")) out.delete(k);
  for (const k of ["tab", "assignee", "sort", "rev", "group", "cols", "f", ...ONE_VALUE]) out.delete(k);
  if (f.tab !== "yours") out.set("tab", f.tab);
  if (f.assignee) out.set("assignee", f.assignee);
  if (f.sort !== "newest") out.set("sort", f.sort);
  if (f.reverse && isColumnSort(f.sort)) out.set("rev", "1");
  if (f.group !== "none") out.set("group", f.group);
  if (f.cols) out.set("cols", f.cols.join(" ") || "none");
  const q = writeFilter(f.q);
  if (q) out.set("f", q);
  return out;
}

/** The view a link opens. Filtered to a colleague, "To answer" could only be empty, so it shows theirs. */
export function shownTab(f: InboxFilters, meId: string): Tab {
  const colleague = f.assignee && f.assignee !== ASSIGNEE_ME && f.assignee !== ASSIGNEE_NONE && f.assignee !== meId;
  return f.tab === "yours" && colleague ? "others" : f.tab;
}

/** What a saved view stores and is matched by: the filters and the search, nothing else, in one order. */
export function viewQuery(search: string | URLSearchParams): string {
  const p = new URLSearchParams(search);
  const out = withFilters(new URLSearchParams(), readFilters(p));
  const q = (p.get("q") ?? "").trim().slice(0, 200);
  if (q) out.set("q", q);
  return out.toString();
}

// ─── what the filter can ask ─────────────────────────────────

type Opt = { value: string; label: string };
export type InboxLists = {
  people: Opt[]; customers: Opt[]; initiatives: Opt[]; lines: Opt[]; queues: Opt[]; cohorts: Opt[]; tags: string[];
  /** The workspace's pick-one and pick-several fields. */
  fields: FieldDef[];
  /** Automation sorts requests by where they go. */
  lanes: boolean;
  /** The workspace has CRM deals or renewal dates. */
  pipeline: boolean;
  severity: boolean;
};

export function inboxFields(l: InboxLists): Field[] {
  const [request, customer] = ["Request", "Customer"];
  const picks = (id: string, group: string, label: string, options: Opt[]): Field => ({ id, group, label, kind: "pick", options });
  return [
    picks("status", request, "Status", Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label }))),
    picks("type", request, "Type", TYPE_OPTIONS),
    picks("owner", request, "Owner", [{ value: ME, label: "Me" }, ...l.people, { value: NONE, label: "Nobody yet" }]),
    { id: "late", group: request, label: "Late", kind: "yes" },
    { id: "words", group: request, label: "Request", kind: "text" },
    ...(l.initiatives.length ? [picks("item", request, "Roadmap item", [{ value: NONE, label: "No roadmap item" }, ...l.initiatives])] : []),
    ...(l.lines.length ? [picks("product", request, "Product", [...l.lines, { value: NONE, label: "No product" }])] : []),
    ...(l.queues.length ? [picks("team", request, "Team", [...l.queues, { value: NONE, label: "No team" }])] : []),
    ...(l.lanes ? [picks("lane", request, "Goes to", LANES.map(x => ({ value: x, label: LANE_NAME[x] })))] : []),
    ...(l.tags.length ? [picks("tag", request, "Tag", l.tags.map(t => ({ value: t, label: t })))] : []),
    ...(l.severity ? [picks("severity", request, "Severity", [{ value: "critical", label: "Critical" }, { value: "high", label: "High" }, { value: "medium", label: "Medium" }, { value: "low", label: "Low" }])] : []),
    picks("customer", customer, "Customer", l.customers),
    { id: "arr", group: customer, label: "ARR", kind: "money", arr: true },
    { id: "reach", group: customer, label: "Number of customers", kind: "number" },
    ...(l.pipeline ? [
      picks("deals", customer, "Deals", [...PIPELINE_FILTERS].map(o => ({ value: o.value === "none" ? NONE : o.value, label: o.label }))),
      { id: "closes", group: customer, label: "Deal closes", kind: "days" } as Field,
      { id: "renewal", group: customer, label: "Renewal", kind: "days" } as Field,
    ] : []),
    ...(l.cohorts.length ? [picks("cohort", customer, "Cohort", l.cohorts)] : []),
    ...l.fields.map(f => picks(`cf.${f.id}`, "Your fields", f.label, [...f.options.map(o => ({ value: o, label: o })), { value: NOT_SET, label: "Not set" }])),
  ];
}

/** When this row's answer is due, or null when nobody waits or no target is set. */
export function rowDueMs(r: ViewRow): number | null {
  if (loopTurn(r) !== "yours") return null;
  return answerDueMs({
    sinceMs: new Date(waitingSince(r)).getTime(), targetHours: r.targetHours ?? null,
    firstDueMs: r.replyDueAtIso ? new Date(r.replyDueAtIso).getTime() : null, answeredBefore: r.vendorReplied,
  });
}

const some = (v: string | null | undefined) => (v ? [v] : []);
const reader = (now: number): Read<ViewRow> => (r, f) => {
  switch (f) {
    case "status": return [r.status];
    case "type": return [r.type];
    case "owner": return some(r.assigneeId);
    case "late": return (rowDueMs(r) ?? Infinity) <= now;
    case "words": return `${r.title} ${r.searchText}`;
    case "item": return some(r.initiativeId);
    case "product": return some(r.lineId);
    case "team": return some(r.queueId);
    case "lane": return some(r.lane);
    case "tag": return r.tags;
    case "severity": return some(r.aiSeverity);
    // A request found by the customers merged into it too.
    case "customer": return [r.accountId, ...(r.mergedAccounts ?? []).map(a => a.id)];
    case "arr": return r.accountArrCents;
    case "reach": return r.reachAccounts;
    case "deals": return r.pipeline.dealKinds;
    case "closes": return r.pipeline.nextCloseMs;
    case "renewal": return r.pipeline.nextRenewalMs;
    case "cohort": return r.cohorts ?? [];
    default: {
      if (!f.startsWith("cf.")) return null;
      const id = f.slice(3);
      const v = id in r.accountFields ? r.accountFields[id] : r.itemFields[id];
      const set = Array.isArray(v) ? v : v === undefined || v === null || v === "" ? [] : [String(v)];
      return set.length ? set : [NOT_SET];
    }
  }
};

/** Whether a row passes `q` (from active()). The filter narrows the table before the tabs bucket it, so every tab count answers for what's shown. */
export const matchesFilter = (r: ViewRow, q: Query, fields: readonly Field[], meId: string, now = Date.now()): boolean =>
  matches(r, q, fields, reader(now), { meId, now });

export const ownedBy = (r: ViewRow, assignee: string | null, meId: string): boolean =>
  assignee === null || r.assigneeId === (assignee === ASSIGNEE_ME ? meId : assignee === ASSIGNEE_NONE ? null : assignee);

/**
 * Whether a row shows under a tab. A request that needs a reply is yours when
 * you own it or nobody does (the number in the menu and on Home), and a
 * colleague's otherwise. Mine is your open loops: closed ones live under Closed.
 */
export function inTab(r: ViewRow, tab: Tab, meId: string): boolean {
  if (tab === "all") return true;
  if (tab === "mine") return r.assigneeId === meId && loopTurn(r) !== "closed";
  if (tab === "eng-done") return engDoneUntold(r);
  if (tab === "yours" || tab === "others") {
    return loopTurn(r) === "yours" && (r.assigneeId === null || r.assigneeId === meId) === (tab === "yours");
  }
  return loopTurn(r) === tab;
}
