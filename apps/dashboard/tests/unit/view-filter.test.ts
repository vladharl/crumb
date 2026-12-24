import { describe, expect, it } from "vitest";
import { active, canAdd, describe as say, EMPTY, matches, money, newCond, parseFilter, readMoney, writeFilter, type Cond, type Field, type Query } from "@/lib/views/query";
import { readUrl, writeUrl, type SavedView } from "@/lib/views/url";
import { dueDay, lanesBy, passes, readRoadmap, roadmapFields, roadmapQuery, valuesOf, type RoadmapFacts } from "@/lib/views/roadmap";
import { NOT_SET } from "@/lib/account-filters";

const NOW = Date.UTC(2026, 11, 24, 15);
const FIELDS = roadmapFields({
  people: [{ value: "u2", label: "Tom" }], areas: [{ value: "a1", label: "Mail" }], customers: [{ value: "c1", label: "Acme" }],
  fields: [{ id: "seg", label: "Segment", type: "select", options: ["Enterprise", "SMB"] }] as never, renewals: true,
});
const item = (over: Partial<RoadmapFacts> = {}): RoadmapFacts => ({
  name: "Bulk export", status: "open", column: "now", isPublic: false, ownerId: "u1", ownerName: "Priya", targetDate: null, targetQuarter: null, confidence: null,
  arrAtStakeCents: 0, accountCount: 0, requestCount: 0, customerIds: [], areaIds: [], nextRenewalMs: null, fields: {}, createdAt: "2026-10-01T00:00:00Z", order: 0, shortId: "I-1", ...over,
});
const c = (f: string, op: string, v: Cond["v"] = null): Cond => ({ f, op, v });
const q = (...of: Query["of"]): Query => ({ join: "and", of });
const ok = (i: RoadmapFacts, query: Query, arrHidden = false) => passes(i, active(query, FIELDS, arrHidden).q, FIELDS, "u1", NOW);

describe("the filter's conditions", () => {
  it("matches picks, me, nobody and is not", () => {
    expect(ok(item(), q(c("owner", "is", ["me"])))).toBe(true);
    expect(ok(item({ ownerId: "u2" }), q(c("owner", "is", ["me"])))).toBe(false);
    expect(ok(item({ ownerId: null }), q(c("owner", "is", ["__none", "u2"])))).toBe(true);
    expect(ok(item({ status: "shipped" }), q(c("stage", "not", ["now", "next"])))).toBe(true);
    expect(ok(item({ customerIds: ["c1", "c2"] }), q(c("customer", "not", ["c1"])))).toBe(false);
  });
  it("compares dollars, counts and days at their edges", () => {
    const at = item({ arrAtStakeCents: 500_000_00, accountCount: 3 });
    expect([ok(at, q(c("arr", "over", 500_000))), ok(at, q(c("arr", "min", 500_000))), ok(at, q(c("arr", "under", 500_000)))]).toEqual([false, true, false]);
    expect([ok(at, q(c("customers", "over", 2))), ok(at, q(c("customers", "under", 3)))]).toEqual([true, false]);
    expect(ok(item({ nextRenewalMs: NOW + 30 * 86_400_000 }), q(c("renewal", "in", 30)))).toBe(true);
    expect(ok(item({ nextRenewalMs: NOW + 40 * 86_400_000 }), q(c("renewal", "in", 30)))).toBe(false);
    expect(ok(item(), q(c("renewal", "in", 30)))).toBe(false);
  });
  it("reads a quarter as its last day, and a shipped item is never late", () => {
    expect(dueDay({ targetDate: null, targetQuarter: "2027-Q1" })).toBe("2027-03-31");
    expect(ok(item({ targetQuarter: "2027-Q1" }), q(c("date", "before", "2027-04-01")))).toBe(true);
    expect(ok(item(), q(c("date", "before", "2027-04-01")))).toBe(false);
    expect(ok(item(), q(c("date", "none")))).toBe(true);
    expect(ok(item({ targetDate: "2026-12-01" }), q(c("date", "late")))).toBe(true);
    expect(ok(item({ targetDate: "2026-12-01", status: "shipped" }), q(c("date", "late")))).toBe(false);
  });
  it("joins with and, or, and one level of groups", () => {
    const query: Query = { join: "and", of: [c("stage", "is", ["now"]), { join: "or", of: [c("arr", "over", 100_000), c("customers", "over", 5)] }] };
    expect(ok(item({ arrAtStakeCents: 200_000_00 }), query)).toBe(true);
    expect(ok(item({ accountCount: 9 }), query)).toBe(true);
    expect(ok(item(), query)).toBe(false);
    expect(ok(item({ accountCount: 9, column: "later" }), query)).toBe(false);
    expect(ok(item({ accountCount: 9, column: "later" }), { ...query, join: "or" })).toBe(true);
  });
  it("lets a half-made condition, or one on a field that is gone, do nothing", () => {
    expect(active(q(newCond(FIELDS[0]!), c("gone", "is", ["x"]), c("name", "has", "  ")), FIELDS)).toEqual({ q: EMPTY, count: 0, skippedArr: false });
    expect(ok(item(), q(c("arr", "is", ["x"])))).toBe(true);
  });
  it("skips ARR for a role that can't see it, and says so", () => {
    const query = q(c("stage", "is", ["now"]), { join: "or", of: [c("arr", "over", 1)] });
    const mine = active(query, FIELDS, true);
    expect(mine).toMatchObject({ count: 1, skippedArr: true });
    expect(JSON.stringify(mine.q)).not.toContain("arr");
    expect(ok(item(), query, true)).toBe(true);
    expect(active(q(c("stage", "is", ["now"])), FIELDS, true).skippedArr).toBe(false);
  });
  it("counts customers without a value as not set", () => {
    expect(valuesOf(["Enterprise", undefined])).toEqual(["Enterprise", NOT_SET]);
    expect(ok(item({ fields: { seg: ["Enterprise", NOT_SET] } }), q(c("cf.seg", "is", ["Enterprise"])))).toBe(true);
    expect(ok(item(), q(c("cf.seg", "is", [NOT_SET])))).toBe(true);
  });
  it("runs a plain read too", () => {
    const F: Field[] = [{ id: "a", group: "", label: "A", kind: "text" }];
    expect(matches({ a: "Hello" }, q(c("a", "has", "ell")), F, r => r.a, { meId: "", now: NOW })).toBe(true);
  });
});

describe("the filter in words", () => {
  it("says it as a sentence", () => {
    const query: Query = { join: "and", of: [c("stage", "is", ["now", "next"]), { join: "or", of: [c("arr", "over", 1_300_000), c("date", "in", 30)] }] };
    expect(say(query, FIELDS)).toBe("Stage is Now or Next and (ARR asking more than $1.3M or Target date within 30 days)");
    expect(say(EMPTY, FIELDS)).toBe("");
  });
  it("reads and writes dollars", () => {
    expect([money(500_000), money(1_300_000), money(1250)]).toEqual(["$500k", "$1.3M", "$1,250"]);
    expect([readMoney("$500k"), readMoney("1.3m"), readMoney("500,000"), readMoney("lots"), readMoney("-5")]).toEqual([500_000, 1_300_000, 500_000, null, null]);
  });
});

describe("the filter in the URL", () => {
  it("comes back as it went, without empty rows", () => {
    const query: Query = { join: "or", of: [c("stage", "is", ["now"]), { join: "and", of: [c("date", "late"), c("arr", "min", 0)] }] };
    expect(parseFilter(writeFilter(query))).toEqual(query);
    expect(writeFilter(q(c("stage", "is", []), c("arr", "over")))).toBe("");
  });
  it("drops junk and keeps the rest", () => {
    for (const s of ["", "{", "[]", "null", '{"c":5}', '{"c":[["a"],[1,"is"],["a","boom",["x"]],{"c":"no"}]}', "x".repeat(7000)]) expect(parseFilter(s), s.slice(0, 20)).toEqual(EMPTY);
    expect(parseFilter('{"j":"or","c":[["stage","is",["now"]],["arr","over",-1]]}')).toEqual(q(c("stage", "is", ["now"])));
    const many = parseFilter(JSON.stringify({ c: Array.from({ length: 40 }, () => ["stage", "is", ["now"]]) }));
    expect(many.of).toHaveLength(30);
    expect(canAdd(many)).toBe(false);
  });
});

describe("a saved view in the URL", () => {
  const view: SavedView = { id: "v1", name: "V", query: roadmapQuery("as=list&sort=arr"), audience: "everyone", people: [], mine: true };
  it("is its id alone, then the whole state beside it once something changed", () => {
    expect(readUrl("view=v1", [view]).params.toString()).toBe("as=list&sort=arr");
    expect(writeUrl(new URLSearchParams("sort=arr&as=list"), view, roadmapQuery)).toBe("view=v1");
    const edited = writeUrl(new URLSearchParams("as=list"), view, roadmapQuery);
    expect(edited).toBe("view=v1&edited=1&as=list");
    expect(readUrl(edited, [view])).toMatchObject({ view, missing: false });
    expect(readUrl(edited, [view]).params.toString()).toBe("as=list");
  });
  it("says when this person can't open it", () => {
    expect(readUrl("view=nope", [view])).toMatchObject({ view: null, missing: true });
    expect(readUrl("", [view]).missing).toBe(false);
  });
});

describe("the roadmap's lanes", () => {
  it("never leaves a board without lanes", () => {
    expect(readRoadmap(new URLSearchParams("group=none")).group).toBe("stage");
    expect(readRoadmap(new URLSearchParams("as=list&group=none&sort=x"))).toMatchObject({ as: "list", group: "none", sort: "order" });
  });
  it("groups by owner and quarter, with nobody and no date last", () => {
    const list = [item({ ownerId: null, ownerName: null }), item({ ownerId: "u2", ownerName: "Tom", targetDate: "2027-02-01" }), item({ targetQuarter: "2026-Q4" })];
    expect(lanesBy(list, "owner").map(l => l.label)).toEqual(["Priya", "Tom", "Nobody"]);
    expect(lanesBy(list, "quarter").map(l => `${l.label} ${l.items.length}`)).toEqual(["Q4 2026 1", "Q1 2027 1", "No date 1"]);
  });
});
