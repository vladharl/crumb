import { STATUS_LABELS } from "@crumb/ui";
import { engDoneUntold, loopTurn } from "@/lib/loop";
import { LANES } from "@/lib/flow/decide";
import type { InboxRow } from "./InboxTable";
import { CLOSE_WINDOWS, PIPELINE_FILTERS, RENEW_WINDOWS, matchesPipeline } from "@/lib/pipeline";
import { EMPTY_ACCOUNT_FILTERS, matchesAccountFilters, readAccountFilters, withAccountFilters, type AccountFilters } from "@/lib/account-filters";

// The inbox's working view lives in the URL, so a link or Back lands on the
// same rows: the tab, the sort, the filters (here) and the search (`q`, kept
// by the table as you type). Saved views store the canonical string. Pure, so
// the parsing and the row filters are unit-tested.

export type Tab = "yours" | "others" | "waiting" | "closed" | "mine" | "all" | "eng-done";
export type SortMode = "newest" | "revenue" | "pipeline" | "score";

export const INITIATIVE_NONE = "__none";
export const ASSIGNEE_ME = "me";
export const ASSIGNEE_NONE = "none";

export type InboxFilters = {
  tab: Tab;
  sort: SortMode;
  status: string | null;
  type: string | null;
  assignee: string | null;   // ASSIGNEE_ME, ASSIGNEE_NONE or a member id
  account: string | null;
  initiative: string | null; // an initiative id or INITIATIVE_NONE
  queue: string | null;      // a team id (Automation > Reply times)
  lane: string | null;       // fix | product | person (lib/flow)
  line: string | null;       // a product line id or INITIATIVE_NONE (no line)
  // ARR band and custom-field filters (lib/account-filters).
  acct: AccountFilters;
  // CRM deals and renewals (lib/pipeline): deal kind, open deal closing
  // within N days, an account asking renews within N days.
  pipe: string | null;
  closes: string | null;
  renews: string | null;
};

/** Every filter off. */
export const NO_FILTERS: InboxFilters = {
  tab: "yours", sort: "newest", status: null, type: null, assignee: null, account: null, initiative: null, queue: null, lane: null, line: null,
  acct: EMPTY_ACCOUNT_FILTERS, pipe: null, closes: null, renews: null,
};

const TABS: ReadonlySet<string> = new Set<Tab>(["yours", "others", "waiting", "closed", "mine", "all", "eng-done"]);
const SORTS: ReadonlySet<string> = new Set<SortMode>(["newest", "revenue", "pipeline", "score"]);
const PIPES: ReadonlySet<string> = new Set(PIPELINE_FILTERS.map(f => f.value));
const CLOSES: ReadonlySet<string> = new Set(CLOSE_WINDOWS.map(f => f.value));
const RENEWS: ReadonlySet<string> = new Set(RENEW_WINDOWS.map(f => f.value));
const STATUSES: ReadonlySet<string> = new Set(Object.keys(STATUS_LABELS));
const TYPES: ReadonlySet<string> = new Set(["bug", "idea", "question"]);
const LANE_KEYS: ReadonlySet<string> = new Set(LANES);
const FILTER_KEYS = ["tab", "status", "type", "assignee", "account", "initiative", "queue", "lane", "line", "sort", "pipe", "closes", "renews"] as const;

// Ids are uuids; anything longer is junk from a hand-edited URL.
const idParam = (v: string | null) => (v && v.length <= 64 ? v : null);

export function readFilters(p: URLSearchParams): InboxFilters {
  const tab = p.get("tab");
  const sort = p.get("sort");
  const status = p.get("status");
  const type = p.get("type");
  return {
    tab: tab && TABS.has(tab) ? (tab as Tab) : "yours",
    sort: sort && SORTS.has(sort) ? (sort as SortMode) : "newest",
    status: status && STATUSES.has(status) ? status : null,
    type: type && TYPES.has(type) ? type : null,
    assignee: idParam(p.get("assignee")),
    account: idParam(p.get("account")),
    initiative: idParam(p.get("initiative")),
    queue: idParam(p.get("queue")),
    lane: pick(p.get("lane"), LANE_KEYS),
    line: idParam(p.get("line")),
    acct: readAccountFilters(p),
    pipe: pick(p.get("pipe"), PIPES),
    closes: pick(p.get("closes"), CLOSES),
    renews: pick(p.get("renews"), RENEWS),
  };
}

const pick = (v: string | null, allowed: ReadonlySet<string>) => (v && allowed.has(v) ? v : null);

/** `params` with the filters written in, defaults left out. Anything else in it (the search, compose=1) is kept. */
export function withFilters(params: URLSearchParams, f: InboxFilters): URLSearchParams {
  const out = withAccountFilters(params, f.acct);
  for (const k of FILTER_KEYS) out.delete(k);
  if (f.tab !== "yours") out.set("tab", f.tab);
  if (f.status) out.set("status", f.status);
  if (f.type) out.set("type", f.type);
  if (f.assignee) out.set("assignee", f.assignee);
  if (f.account) out.set("account", f.account);
  if (f.initiative) out.set("initiative", f.initiative);
  if (f.queue) out.set("queue", f.queue);
  if (f.lane) out.set("lane", f.lane);
  if (f.line) out.set("line", f.line);
  if (f.pipe) out.set("pipe", f.pipe);
  if (f.closes) out.set("closes", f.closes);
  if (f.renews) out.set("renews", f.renews);
  if (f.sort !== "newest") out.set("sort", f.sort);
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

/** The filters narrow the table before the tabs bucket it, so every tab count answers for what's shown. */
export function matchesFilters(r: InboxRow, f: InboxFilters, meId: string, known?: ReadonlySet<string>, now = Date.now()): boolean {
  if (f.status && r.status !== f.status) return false;
  if (f.type && r.type !== f.type) return false;
  if (f.account && r.accountId !== f.account && !r.mergedAccounts?.some(a => a.id === f.account)) return false;
  if (f.assignee === ASSIGNEE_ME) { if (r.assigneeId !== meId) return false; }
  else if (f.assignee === ASSIGNEE_NONE) { if (r.assigneeId !== null) return false; }
  else if (f.assignee && r.assigneeId !== f.assignee) return false;
  if (f.initiative === INITIATIVE_NONE) { if (r.initiativeId !== null) return false; }
  else if (f.initiative && r.initiativeId !== f.initiative) return false;
  if (f.queue && r.queueId !== f.queue) return false;
  if (f.lane && r.lane !== f.lane) return false;
  if (f.line === INITIATIVE_NONE) { if (r.lineId) return false; }
  else if (f.line && r.lineId !== f.line) return false;
  if (!matchesAccountFilters(r, f.acct, known)) return false;
  if ((f.pipe || f.closes || f.renews) && !matchesPipeline(r.pipeline, f, now)) return false;
  return true;
}

/**
 * Whether a row shows under a tab. A request that needs a reply is yours when
 * you own it or nobody does (the number in the menu and on Home), and a
 * colleague's otherwise. Mine is your open loops: closed ones live under Closed.
 */
export function inTab(r: InboxRow, tab: Tab, meId: string): boolean {
  if (tab === "all") return true;
  if (tab === "mine") return r.assigneeId === meId && loopTurn(r) !== "closed";
  if (tab === "eng-done") return engDoneUntold(r);
  if (tab === "yours" || tab === "others") {
    return loopTurn(r) === "yours" && (r.assigneeId === null || r.assigneeId === meId) === (tab === "yours");
  }
  return loopTurn(r) === tab;
}
