// The roadmap's view: its filter fields, how it is grouped and sorted, and its
// URL. Pure and client-safe.

import { CONFIDENCE, CONFIDENCE_LABEL, QUARTER_RE, quarterLabel, quarterOf, targetText } from "@/lib/roadmap-timeline";
import { NOT_SET, filterable } from "@/lib/account-filters";
import type { FieldDef } from "@/lib/custom-fields";
import type { CustomValue } from "@crumb/db";
import { EMPTY, ME, NONE, matches, parseFilter, writeFilter, type Field, type Query, type Read } from "./query";

export type Lane = "unscheduled" | "now" | "next" | "later" | "shipped";
export const LANES: ReadonlyArray<{ value: Lane; label: string }> = [
  { value: "unscheduled", label: "Unscheduled" }, { value: "now", label: "Now" }, { value: "next", label: "Next" },
  { value: "later", label: "Later" }, { value: "shipped", label: "Shipped" },
];
export const STATUSES = [
  { value: "open", label: "Open" }, { value: "in_progress", label: "In progress" }, { value: "shipped", label: "Shipped" }, { value: "parked", label: "Set aside" },
] as const;

/** What the filter reads off a roadmap item. */
export type RoadmapFacts = {
  name: string;
  status: string;
  column: string | null;
  isPublic: boolean;
  ownerId: string | null;
  ownerName: string | null;
  targetDate: string | null;
  targetQuarter: string | null;
  confidence: string | null;
  arrAtStakeCents: number;
  accountCount: number;
  requestCount: number;
  /** Who asks: the customers behind its open requests and its votes. */
  customerIds: string[];
  areaIds: string[];
  /** The soonest renewal among them, epoch ms. */
  nextRenewalMs: number | null;
  /** Their values for each pick-one and pick-several customer field. */
  fields: Record<string, string[]>;
  createdAt: string;
  order: number;
  shortId: string;
};

/** Shipped is a status, not a column, so a shipped item is in Shipped whatever its column. */
export const laneOf = (i: { status: string; column: string | null }): Lane => (i.status === "shipped" ? "shipped" : (i.column as Lane | null) ?? "unscheduled");

/** The day an item is aimed at: its date, else the last day of its quarter. */
export function dueDay(i: Pick<RoadmapFacts, "targetDate" | "targetQuarter">): string | null {
  if (i.targetDate) return i.targetDate;
  const m = i.targetQuarter?.match(QUARTER_RE);
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) * 3, 0)).toISOString().slice(0, 10) : null;
}

type Opt = { value: string; label: string };
export type RoadmapLists = { people: Opt[]; areas: Opt[]; customers: Opt[]; fields: FieldDef[]; renewals: boolean };

export function roadmapFields(l: RoadmapLists): Field[] {
  const [item, asking] = ["Roadmap item", "Customers asking"];
  return [
    { id: "stage", group: item, label: "Stage", kind: "pick", options: LANES },
    { id: "status", group: item, label: "Status", kind: "pick", options: STATUSES },
    { id: "owner", group: item, label: "Owner", kind: "pick", options: [{ value: ME, label: "Me" }, ...l.people, { value: NONE, label: "Nobody" }] },
    { id: "date", group: item, label: "Target date", kind: "date" },
    { id: "confidence", group: item, label: "Confidence", kind: "pick", options: [...CONFIDENCE.map(c => ({ value: c, label: CONFIDENCE_LABEL[c].replace(" confidence", "") })), { value: NONE, label: "Not set" }] },
    ...(l.areas.length ? [{ id: "area", group: item, label: "Area", kind: "pick", options: l.areas } as const] : []),
    { id: "public", group: item, label: "Public", kind: "yes" },
    { id: "name", group: item, label: "Name", kind: "text" },
    { id: "arr", group: asking, label: "ARR asking", kind: "money", arr: true },
    { id: "customers", group: asking, label: "Number of customers", kind: "number" },
    { id: "requests", group: asking, label: "Number of open requests", kind: "number" },
    { id: "customer", group: asking, label: "Customer", kind: "pick", options: l.customers },
    ...(l.renewals ? [{ id: "renewal", group: asking, label: "Next renewal", kind: "days" } as const] : []),
    ...l.fields.filter(filterable).map(f => ({
      id: `cf.${f.id}`, group: asking, label: f.label, kind: "pick" as const,
      options: [...f.options.map(o => ({ value: o, label: o })), { value: NOT_SET, label: "Not set" }],
    })),
  ];
}

const read: Read<RoadmapFacts> = (i, f) => {
  switch (f) {
    case "stage": return [laneOf(i)];
    case "status": return [i.status];
    case "owner": return i.ownerId ? [i.ownerId] : [];
    case "date": return dueDay(i);
    case "confidence": return i.confidence ? [i.confidence] : [];
    case "area": return i.areaIds;
    case "public": return i.isPublic;
    case "name": return i.name;
    case "arr": return i.arrAtStakeCents;
    case "customers": return i.accountCount;
    case "requests": return i.requestCount;
    case "customer": return i.customerIds;
    case "renewal": return i.nextRenewalMs;
    default: return f.startsWith("cf.") ? i.fields[f.slice(3)] ?? [NOT_SET] : null;
  }
};
const late = (now: number) => (i: RoadmapFacts) => i.status !== "shipped" && targetText(i.targetDate, i.targetQuarter, new Date(now)).late;

/** `q` comes from active(), so its conditions are whole and allowed. */
export const passes = (i: RoadmapFacts, q: Query, fields: readonly Field[], meId: string, now: number) =>
  matches(i, q, fields, read, { meId, now, late: late(now) });

/** One item's customers' values for a field. A customer without one counts as "not set". */
export function valuesOf(vals: Array<CustomValue | undefined>): string[] {
  const out = new Set<string>();
  for (const v of vals) {
    const list = (Array.isArray(v) ? v : v === undefined || v === null || v === "" ? [] : [String(v)]) as string[];
    if (list.length === 0) out.add(NOT_SET);
    for (const x of list) out.add(x);
  }
  if (out.size === 0) out.add(NOT_SET);
  return [...out];
}

// ─── display ─────────────────────────────────────────────────

export type As = "board" | "list";
export type GroupBy = "stage" | "owner" | "status" | "quarter" | "none";
export type Sort = "order" | "date" | "arr" | "customers" | "newest";
export const GROUPS: ReadonlyArray<{ value: GroupBy; label: string }> = [
  { value: "stage", label: "Stage" }, { value: "owner", label: "Owner" }, { value: "status", label: "Status" }, { value: "quarter", label: "Quarter" }, { value: "none", label: "Nothing" },
];
export const SORTS: ReadonlyArray<{ value: Sort; label: string; arr?: true }> = [
  { value: "order", label: "Board order" }, { value: "date", label: "Target date" }, { value: "arr", label: "ARR asking", arr: true },
  { value: "customers", label: "Number of customers" }, { value: "newest", label: "Newest" },
];

export type RoadmapView = { as: As; group: GroupBy; sort: Sort; q: Query };
export const PLAIN: RoadmapView = { as: "board", group: "stage", sort: "order", q: EMPTY };

export function readRoadmap(p: URLSearchParams): RoadmapView {
  const one = <T extends string>(k: string, list: ReadonlyArray<{ value: T }>, d: T) => list.find(x => x.value === p.get(k))?.value ?? d;
  const as: As = p.get("as") === "list" ? "list" : "board";
  const group = one("group", GROUPS, "stage");
  // A board always has lanes.
  return { as, group: as === "board" && group === "none" ? "stage" : group, sort: one("sort", SORTS, "order"), q: parseFilter(p.get("f")) };
}
export function writeRoadmap(v: RoadmapView): URLSearchParams {
  const p = new URLSearchParams();
  if (v.as !== "board") p.set("as", v.as);
  if (v.group !== "stage") p.set("group", v.group);
  if (v.sort !== "order") p.set("sort", v.sort);
  const f = writeFilter(v.q);
  if (f) p.set("f", f);
  return p;
}
export const roadmapQuery = (search: string | URLSearchParams) => writeRoadmap(readRoadmap(new URLSearchParams(search))).toString();

/** The lanes for a grouping other than the stage: only the ones with something in them, "none" last. */
export function lanesBy<T extends RoadmapFacts>(items: T[], group: GroupBy): Array<{ key: string; label: string; items: T[] }> {
  if (group === "none") return [{ key: "all", label: "", items }];
  const by = new Map<string, T[]>();
  const keyOf = (i: T) => {
    if (group === "owner") return i.ownerId ?? "";
    if (group === "quarter") { const d = dueDay(i); return d ? quarterOf(new Date(`${d}T00:00:00Z`)) : ""; }
    return group === "status" ? i.status : laneOf(i);
  };
  for (const i of items) by.set(keyOf(i), [...(by.get(keyOf(i)) ?? []), i]);
  const order: ReadonlyArray<{ value: string; label: string }> =
    group === "status" ? STATUSES : group === "stage" ? LANES
    : [...by.keys()].filter(Boolean).map(k => ({ value: k, label: group === "quarter" ? quarterLabel(k) : by.get(k)![0]!.ownerName ?? "" }))
      .sort((a, b) => (group === "quarter" ? a.value.localeCompare(b.value) : a.label.localeCompare(b.label)));
  return [...order, { value: "", label: group === "owner" ? "Nobody" : "No date" }]
    .flatMap(o => (by.has(o.value) ? [{ key: o.value ? `${group}:${o.value}` : `${group}:`, label: o.label, items: by.get(o.value)! }] : []));
}

const byOrder = (a: RoadmapFacts, b: RoadmapFacts) => a.order - b.order || a.shortId.localeCompare(b.shortId);
export function compare(sort: Sort): (a: RoadmapFacts, b: RoadmapFacts) => number {
  switch (sort) {
    case "date": return (a, b) => (dueDay(a) ?? "9999").localeCompare(dueDay(b) ?? "9999") || byOrder(a, b);
    case "arr": return (a, b) => b.arrAtStakeCents - a.arrAtStakeCents || byOrder(a, b);
    case "customers": return (a, b) => b.accountCount - a.accountCount || byOrder(a, b);
    case "newest": return (a, b) => b.createdAt.localeCompare(a.createdAt) || byOrder(a, b);
    default: return byOrder;
  }
}
