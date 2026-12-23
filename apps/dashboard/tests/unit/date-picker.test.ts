import { describe, expect, it } from "vitest";
import { addMonths, monthWeeks } from "../../../../packages/ui/src/date-picker";

describe("the calendar's days", () => {
  it("holds a month move to the month's last day", () => {
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2027-01-15", -1)).toBe("2026-12-15");
  });
  it("lays a month out in whole weeks from Sunday", () => {
    // 1 January 2027 is a Friday.
    const w = monthWeeks("2027-01-20");
    expect(w[0]).toEqual([null, null, null, null, null, "2027-01-01", "2027-01-02"]);
    expect(w.every(x => x.length === 7)).toBe(true);
    expect(w.flat().filter(Boolean)).toHaveLength(31);
  });
  it("adds no empty week when a month fills its weeks", () => {
    expect(monthWeeks("2026-02-01")).toHaveLength(4);
  });
});
