// What the Insights page is looking at: the filters, the date range, the
// section and the view options. All of it lives in the URL, so a link, Back
// or a saved view lands on the same page. Pure (no database), so the parsing
// is unit-tested; lib/insights/scope-sql.ts turns a Scope into SQL.

import { readAccountFilters, withAccountFilters } from "@/lib/account-filters";
import { RANGES as MAP_RANGES, resolveRange, rangeText, type Range } from "@/lib/areas-range";

export type Section = "overview" | "loop" | "revenue" | "themes";
export const SECTIONS: Array<{ key: Section; label: string }> = [
  { key: "overview", label: "Overview" },
  { key: "loop", label: "Loop" },
  { key: "revenue", label: "Revenue" },
  { key: "themes", label: "Themes" },
];

export type Tier = "enterprise" | "mid" | "smb" | "none";
export const TIERS: Array<{ key: Tier; label: string }> = [
  { key: "enterprise", label: "Enterprise (≥$100k)" },
  { key: "mid", label: "Mid-market ($10k to $100k)" },
  { key: "smb", label: "SMB (<$10k)" },
  { key: "none", label: "ARR not set" },
];

export const TYPES: Array<{ key: string; label: string }> = [
  { key: "bug", label: "Bugs" },
  { key: "idea", label: "Ideas" },
  { key: "question", label: "Questions" },
  { key: "integration", label: "Integrations" },
];

// Where an item came from. Native paths (widget, manual, API) leave
// items.source null, which the filter calls "native".
export const SOURCE_LABELS: Record<string, string> = {
  native: "Widget, manual or API",
  email: "Email",
  zendesk: "Zendesk",
  intercom: "Intercom",
  gong: "Gong",
  freshdesk: "Freshdesk",
  freshchat: "Freshchat",
  pendo: "Pendo",
  qualtrics: "Qualtrics",
  portal: "Ideas portal",
  github: "GitHub",
  discord: "Discord",
  servicenow: "ServiceNow",
  slack: "Slack",
  salesforce: "Salesforce",
  line: "Chat assistant",
};
export const sourceLabel = (k: string) => SOURCE_LABELS[k] ?? k.charAt(0).toUpperCase() + k.slice(1);

export type Split = "none" | "type" | "status";
export type RankBy = "arr" | "accounts" | "locations";

/** Date ranges, the same set as the product map plus the default 3 months. */
export const RANGE_OPTIONS = MAP_RANGES;
export const DEFAULT_RANGE = "3m";

export type Scope = {
  section: Section;
  range: Range;
  account: string | null;
  tier: Tier | null;
  type: string | null;
  source: string | null;
  tag: string | null;
  assignee: string | null; // a member id, or "me", or "none"
  initiative: string | null;
  area: string | null; // a product area id (a theme counts its areas too)
  line: string | null; // a product line id
  split: Split;
  rank: RankBy;
  /** A second scope to compare with: "all", "tier:<t>" or "type:<t>". */
  cmp: string | null;
  /** Custom-field filters: field id -> choice (lib/account-filters). */
  fields: Record<string, string>;
  /** A product analytics cohort the requester is in (lib/account-filters). */
  cohort?: string | null;
};

type Params = Record<string, string | string[] | undefined>;

/** The params as URLSearchParams (the first of any repeated key). */
function paramsOf(sp: Params): URLSearchParams {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) { const x = one(v); if (x !== undefined) p.set(k, x); }
  return p;
}
const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);
// Ids are uuids; anything longer is junk from a hand-edited URL.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (v: string | undefined, ...words: string[]): string | null => (v && (UUID.test(v) || words.includes(v)) ? v : null);
const pick = <T extends string>(v: string | undefined, keys: readonly T[]): T | null =>
  v && (keys as readonly string[]).includes(v) ? (v as T) : null;

const CMP_RE = /^(all|tier:(enterprise|mid|smb|none)|type:(bug|idea|question|integration))$/;

export function parseScope(sp: Params, now = new Date()): Scope {
  const g = (k: string) => one(sp[k]);
  const t = g("t");
  const range = resolveRange({ t: t ?? (g("from") || g("to") ? undefined : DEFAULT_RANGE), from: g("from"), to: g("to") }, now);
  const cmp = g("cmp");
  return {
    section: pick(g("v"), SECTIONS.map(s => s.key)) ?? "overview",
    range,
    account: id(g("account")),
    tier: pick(g("tier"), TIERS.map(x => x.key)),
    type: pick(g("type"), TYPES.map(x => x.key)),
    source: /^[a-z_]{1,16}$/.test(g("source") ?? "") ? g("source")! : null,
    tag: id(g("tag")),
    assignee: id(g("assignee"), "me", "none"),
    initiative: id(g("initiative"), "none"),
    area: id(g("area")),
    line: id(g("line"), "none"),
    split: pick(g("split"), ["none", "type", "status"] as const) ?? "none",
    rank: pick(g("rank"), ["arr", "accounts", "locations"] as const) ?? "accounts",
    cmp: cmp && CMP_RE.test(cmp) ? cmp : null,
    fields: readAccountFilters(paramsOf(sp)).fields,
    cohort: readAccountFilters(paramsOf(sp)).cohort ?? null,
  };
}

export type ScopePatch = Partial<Omit<Scope, "range">> & { range?: Range | null };

/** The query string for `scope` with `patch` applied, defaults left out, in one order. */
export function scopeQuery(scope: Scope, patch: ScopePatch = {}): string {
  const s = { ...scope, ...patch, range: patch.range ?? scope.range };
  const p = new URLSearchParams();
  if (s.section !== "overview") p.set("v", s.section);
  if (s.range.key === "custom") {
    if (s.range.from) p.set("from", s.range.from);
    if (s.range.to) p.set("to", s.range.to);
  } else if (s.range.key !== DEFAULT_RANGE) p.set("t", s.range.key);
  if (s.account) p.set("account", s.account);
  if (s.tier) p.set("tier", s.tier);
  if (s.type) p.set("type", s.type);
  if (s.source) p.set("source", s.source);
  if (s.tag) p.set("tag", s.tag);
  if (s.assignee) p.set("assignee", s.assignee);
  if (s.initiative) p.set("initiative", s.initiative);
  if (s.area) p.set("area", s.area);
  if (s.line) p.set("line", s.line);
  if (s.split !== "none") p.set("split", s.split);
  if (s.rank !== "accounts") p.set("rank", s.rank);
  if (s.cmp) p.set("cmp", s.cmp);
  return withAccountFilters(p, { arr: null, cohort: s.cohort ?? null, fields: s.fields }).toString();
}

export function insightsHref(scope: Scope, patch: ScopePatch = {}): string {
  const q = scopeQuery(scope, patch);
  return q ? `/insights?${q}` : "/insights";
}

/** Drill-down: the requests behind a number, as a list. `m` names the metric. */
export type Metric = "new" | "open" | "awaiting" | "untold" | "shipped" | "decided" | "status" | "aged" | "told" | "replied" | "heard" | "build" | "fix";
export function requestsHref(scope: Scope, m: Metric, extra: Record<string, string> = {}, patch: ScopePatch = {}): string {
  const p = new URLSearchParams(scopeQuery(scope, { ...patch, section: "overview", split: "none", cmp: null }));
  p.set("m", m);
  for (const [k, v] of Object.entries(extra)) p.set(k, v);
  return `/insights/requests?${p.toString()}`;
}

/** How many filters are on (the range and section aside). */
export function filterCount(s: Scope): number {
  return [s.account, s.tier, s.type, s.source, s.tag, s.assignee, s.initiative, s.area, s.line, s.cohort].filter(Boolean).length
    + Object.keys(s.fields).length;
}

/** The comparison scope, as filter overrides on top of the current scope. */
export function compareScope(s: Scope): { label: string; patch: ScopePatch } | null {
  if (!s.cmp) return null;
  if (s.cmp === "all") return { label: "Whole workspace", patch: { account: null, tier: null, type: null, source: null, tag: null, assignee: null, initiative: null, area: null, line: null, fields: {}, cohort: null } };
  const [k, v] = s.cmp.split(":");
  if (k === "tier") return { label: TIERS.find(t => t.key === v)?.label ?? v, patch: { tier: v as Tier } };
  return { label: TYPES.find(t => t.key === v)?.label ?? v, patch: { type: v } };
}

export function rangeLabel(r: Range): string {
  if (r.key === "custom") return rangeText(r) ?? "Custom range";
  if (r.key === "3m") return "Last 3 months";
  if (r.key === "6m") return "Last 6 months";
  if (r.key === "12m") return "Last 12 months";
  if (r.key === "lq") return "Last quarter";
  return "All time";
}

/** The window just before `r`, the same length, for period-over-period deltas. Null for all time. */
export function priorWindow(r: Range, now = new Date()): { since: Date; until: Date } | null {
  if (!r.since) return null;
  const until = r.until ?? now;
  const len = until.getTime() - r.since.getTime();
  return { since: new Date(r.since.getTime() - len), until: r.since };
}

/** Week buckets for up to 6 months, months beyond that. */
export function bucketUnit(r: Range, now = new Date()): "week" | "month" {
  if (!r.since) return "month";
  const until = r.until ?? now;
  return until.getTime() - r.since.getTime() > 190 * 86_400_000 ? "month" : "week";
}
