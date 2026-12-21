import { describe, expect, it } from "vitest";
import { demoDaysBehind, moveJsonDates, moveQuarter } from "@crumb/db";

const DAY = 86_400_000;

describe("keeping the demo's dates fresh", () => {
  it("waits for a full day, then counts whole days from the seed", () => {
    const seeded = Date.parse("2026-12-21T20:26:00Z");
    const createdAt = new Date(seeded - 200 * DAY);
    expect(demoDaysBehind(createdAt, seeded)).toBe(0);
    expect(demoDaysBehind(createdAt, seeded + DAY - 1)).toBe(0);
    expect(demoDaysBehind(createdAt, seeded + DAY)).toBe(1);
    expect(demoDaysBehind(createdAt, seeded + 30.5 * DAY)).toBe(30);
    // The move takes createdAt along, so the same call finds nothing left.
    expect(demoDaysBehind(new Date(createdAt.getTime() + 30 * DAY), seeded + 30.5 * DAY)).toBe(0);
    expect(demoDaysBehind(new Date(seeded), seeded)).toBe(0);
  });

  it("moves dates inside JSON and leaves other text alone", () => {
    expect(moveJsonDates({
      gainsight: { renewal: "2026-12-31", syncedAt: "2026-12-21T09:00:00.000Z", health: 34 },
      log: [{ t: "2026-12-21T09:00:00.000Z", msg: "failed on 2026-12-21" }], none: null, version: "6.2.0",
    }, 2)).toEqual({
      gainsight: { renewal: "2027-01-02", syncedAt: "2026-12-23T09:00:00.000Z", health: 34 },
      log: [{ t: "2026-12-23T09:00:00.000Z", msg: "failed on 2026-12-21" }], none: null, version: "6.2.0",
    });
  });

  it("moves a roadmap quarter over a year end", () => {
    expect(moveQuarter("2026-Q4", 1)).toBe("2027-Q1");
    expect(moveQuarter("2026-Q4", 6)).toBe("2028-Q2");
    expect(moveQuarter("soon", 1)).toBe("soon");
  });
});
