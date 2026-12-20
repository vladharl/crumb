import { describe, expect, it } from "vitest";
import { addQuarters, cleanConfidence, cleanQuarter, quarterLabel, quarterOf, quarterOptions, timelineColumns } from "@/lib/roadmap-timeline";

describe("roadmap timeline", () => {
  const now = new Date("2027-02-10T12:00:00Z");

  it("reads and names quarters", () => {
    expect(quarterOf(now)).toBe("2027-Q1");
    expect(quarterLabel("2027-Q3")).toBe("Q3 2027");
    expect(addQuarters("2027-Q4", 1)).toBe("2028-Q1");
    expect(addQuarters("2027-Q1", -1)).toBe("2026-Q4");
    expect(cleanQuarter("2027-Q5")).toBeNull();
    expect(cleanQuarter("2027-Q2")).toBe("2027-Q2");
    expect(cleanConfidence("high")).toBe("high");
    expect(cleanConfidence("sure")).toBeNull();
  });

  it("offers last quarter through two years out, and keeps an older saved one", () => {
    const opts = quarterOptions(now);
    expect(opts[0]).toBe("2026-Q4");
    expect(opts).toHaveLength(10);
    expect(quarterOptions(now, "2025-Q1")[0]).toBe("2025-Q1");
  });

  it("groups by quarter, folds late ones into this quarter, and skips shipped", () => {
    const e = (name: string, targetQuarter: string | null, lane = "now") => ({ name, targetQuarter, lane });
    const cols = timelineColumns([
      e("Late", "2026-Q3"), e("Now", "2027-Q1"), e("Later", "2027-Q3", "later"), e("Undated", null, "next"), e("Done", "2027-Q1", "shipped"),
    ], now);
    expect(cols.map(c => [c.label, c.entries.map(x => x.name)])).toEqual([
      ["Q1 2027", ["Late", "Now"]],
      ["Q3 2027", ["Later"]],
      ["Not dated yet", ["Undated"]],
    ]);
  });
});
