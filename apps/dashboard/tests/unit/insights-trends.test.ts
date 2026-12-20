import { describe, expect, it } from "vitest";
import { changeText, rankMovers, splitPValue } from "@/lib/insights/trends";

describe("trend significance", () => {
  it("matches the exact two-sided binomial test", () => {
    expect(splitPValue(10, 0)).toBeCloseTo(2 / 1024, 6);
    expect(splitPValue(15, 5)).toBeCloseTo(0.04139, 4);
    expect(splitPValue(6, 4)).toBeCloseTo(0.7539, 4);
    expect(splitPValue(5, 5)).toBe(1);
    expect(splitPValue(0, 0)).toBe(1);
    // Symmetric, and stable for big counts.
    expect(splitPValue(5, 15)).toBeCloseTo(splitPValue(15, 5), 10);
    expect(splitPValue(600, 400)).toBeLessThan(1e-9);
  });

  it("ranks clear changes first and drops thin or flat rows", () => {
    const rows = [
      { id: "a", name: "Exports", cur: 15, prev: 5 },
      { id: "b", name: "Search", cur: 6, prev: 4 },
      { id: "c", name: "Tiny", cur: 2, prev: 0 },
      { id: "d", name: "Flat", cur: 7, prev: 7 },
      { id: "e", name: "Billing", cur: 1, prev: 12 },
    ];
    const m = rankMovers(rows);
    expect(m.map(r => [r.name, r.significant])).toEqual([["Billing", true], ["Exports", true], ["Search", false]]);
  });

  it("writes the change", () => {
    expect(changeText(15, 5)).toBe("+200%");
    expect(changeText(1, 12)).toBe("−92%");
    expect(changeText(3, 0)).toBe("new");
  });
});
