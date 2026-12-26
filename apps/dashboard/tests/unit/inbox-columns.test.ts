import { describe, expect, it } from "vitest";
import { columnText, gridOf, inboxColumns, shownColumns, valueOf } from "@/app/(app)/inbox/columns";
import type { ViewRow } from "@/app/(app)/inbox/view";
import { cleanColumns, NO_FILTERS, readFilters, viewQuery, withFilters } from "@/app/(app)/inbox/view-query";
import type { FieldDef } from "@/lib/custom-fields";
import { EMPTY_PIPELINE } from "@/lib/pipeline";

// The inbox's columns: what the URL and a saved view keep of them, which ones a
// workspace and a role get, and what a request says in each.

const field = (id: string, label: string, type: string) => ({ id, label, type, options: [] }) as unknown as FieldDef;
const SCORING = { name: "RICE", formula: "reach", fields: [], usesRevenue: false };
const all = (over: object = {}) => inboxColumns({
  scoring: SCORING, arrHidden: false, pipeline: true, severity: true, tags: true, teams: [{ value: "t1", label: "Core" }], lines: [{ value: "l1", label: "App" }],
  accountFields: [field("seg", "Segment", "select"), field("own", "Owner", "text")], itemFields: [field("eff", "Effort", "number"), field("day", "Promised", "date")], ...over,
});
const row = (over: object = {}) => ({
  id: "i", type: "idea", status: "open", tags: [], accountName: "Acme", arrAtStakeCents: 0, reachAccounts: 2, pipeline: EMPTY_PIPELINE, aiSeverity: null,
  createdAtIso: "2026-10-01T00:00:00.000Z", accountFields: {}, itemFields: {}, queueId: null, lineId: null, ...over,
}) as unknown as ViewRow;
const col = (id: string) => all().find(c => c.id === id)!;
const NOW = Date.parse("2026-12-01T12:00:00Z");

describe("columns in the URL", () => {
  it("keeps picked columns in one order, and the usual ones out of it", () => {
    expect(viewQuery("cols=arr+customer")).toBe("cols=customer+arr");
    expect(viewQuery("cols=due+owner+status+item+customer")).toBe("");
    expect(viewQuery("cols=cf.b+junk+arr+cf.a+arr")).toBe("cols=arr+cf.a+cf.b");
    expect(viewQuery("cols=junk")).toBe("");
    expect(cleanColumns([])).toEqual([]);
  });

  it("can show the request alone", () => {
    const qs = withFilters(new URLSearchParams(), { ...NO_FILTERS, cols: [] }).toString();
    expect(qs).toBe("cols=none");
    expect(readFilters(new URLSearchParams(qs)).cols).toEqual([]);
  });

  it("turns only a column's sort around", () => {
    expect(viewQuery("sort=arr&rev=1")).toBe("sort=arr&rev=1");
    expect(viewQuery("sort=revenue&rev=1")).toBe("sort=revenue");
    expect(viewQuery("rev=1")).toBe("");
    expect(viewQuery("sort=cf.eff")).toBe("sort=cf.eff");
  });
});

describe("the columns a table can show", () => {
  it("offers no amount to a role that can't see ARR, and only what the workspace has", () => {
    const ids = (o: object) => all(o).map(c => c.id);
    expect(ids({})).toEqual(expect.arrayContaining(["arr", "pipeline", "score", "team", "product", "tags", "severity", "renewal"]));
    expect(ids({ arrHidden: true }).filter(id => ["arr", "pipeline"].includes(id))).toEqual([]);
    expect(ids({ scoring: null, pipeline: false, severity: false, tags: false, teams: [], lines: [], accountFields: [], itemFields: [] }))
      .toEqual(["customer", "arr", "reach", "item", "type", "status", "owner", "created", "due"]);
  });

  it("shows the usual ones until others are picked, and skips one that is gone", () => {
    expect(shownColumns(all(), null).map(c => c.id)).toEqual(["customer", "item", "status", "owner", "due"]);
    expect(shownColumns(all({ arrHidden: true }), ["arr", "status", "cf.gone"]).map(c => c.id)).toEqual(["status"]);
  });

  it("tells a field apart from a column with the same name", () => {
    expect(all().filter(c => c.label.startsWith("Owner")).map(c => c.label)).toEqual(["Owner", "Owner (customer)"]);
    expect(all({ itemFields: [field("s2", "Segment", "text")] }).filter(c => c.label.startsWith("Segment")).map(c => c.label)).toEqual(["Segment (customer)", "Segment (request)"]);
  });

  it("says what a request has, and nothing for what isn't set", () => {
    const text = (id: string, over: object) => columnText(row(over), col(id), () => 12.34, NOW);
    expect(text("arr", { arrAtStakeCents: 48_000_00 })).toBe("$48k");
    expect(text("arr", {})).toBe("");
    expect(valueOf(row(), col("arr"), null)).toBeNull();
    expect(text("score", {})).toBe("12.3");
    expect(valueOf(row(), col("score"), () => NaN)).toBeNull();
    expect(text("team", { queueId: "t1" })).toBe("Core");
    expect(text("tags", { tags: ["a", "b"] })).toBe("a, b");
    expect(text("renewal", { pipeline: { ...EMPTY_PIPELINE, nextRenewalMs: Date.parse("2027-01-05T00:00:00Z") } })).toBe("5 Jan 2027");
    expect(text("cf.eff", { itemFields: { eff: 1200 } })).toBe("1,200");
    expect(text("cf.eff", { itemFields: { eff: 0 } })).toBe("0");
    expect(text("cf.day", { itemFields: { day: "2026-12-24" } })).toBe("24 Dec");
    expect(text("cf.seg", { accountFields: { seg: "SMB" } })).toBe("SMB");
  });

  it("gives every column a track", () => {
    const cols = shownColumns(all(), ["customer", "arr"]);
    expect(gridOf(cols)).toMatchObject({ columns: "28px minmax(220px, 1.8fr) minmax(150px, 1fr) 72px 62px", minWidth: 28 + 220 + 150 + 72 + 62 + 36 + 14 * 4 });
    // The phone's card has a line only for what is picked.
    expect(gridOf(cols).card).toBe('"check title title actions" "check acct acct acct" "check extra extra extra"');
  });
});
