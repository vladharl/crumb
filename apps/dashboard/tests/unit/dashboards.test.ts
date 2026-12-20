import { describe, expect, it } from "vitest";
import { cleanCards, cleanSchedule, isDue, localParts, scheduleText } from "@/lib/dashboards";

const A = "11111111-1111-1111-1111-111111111111";
const B = "22222222-2222-2222-2222-222222222222";

describe("dashboards", () => {
  it("keeps known cards once, in order, and drops ARR cards when hidden", () => {
    expect(cleanCards(["top", "nope", "top", "statusArr", "kpis"])).toEqual(["top", "statusArr", "kpis"]);
    expect(cleanCards(["top", "statusArr", "tier", "kpis"], true)).toEqual(["top", "kpis"]);
  });

  it("turns a schedule off when no allowed recipient is left", () => {
    expect(cleanSchedule({ freq: "weekly", recipients: [B] }, new Set([A]))).toEqual({ freq: "off" });
    expect(cleanSchedule({ freq: "daily", hour: 30, tz: "Not/AZone", recipients: [A, A] }, new Set([A])))
      .toEqual({ freq: "daily", hour: 9, tz: "UTC", recipients: [A] });
  });

  it("reads the local hour and weekday in a time zone", () => {
    // 2026-12-21 14:30 UTC is Monday 9:30 AM in New York.
    expect(localParts(new Date("2026-12-21T14:30:00Z"), "America/New_York")).toEqual({ weekday: 1, hour: 9 });
  });

  it("sends a weekly dashboard once, on its day, from its hour on", () => {
    const s = { freq: "weekly" as const, weekday: 1, hour: 9, tz: "America/New_York", recipients: [A] };
    expect(isDue(s, null, new Date("2026-12-21T13:30:00Z"))).toBe(false); // 8:30 AM
    expect(isDue(s, null, new Date("2026-12-21T14:05:00Z"))).toBe(true);
    expect(isDue(s, new Date("2026-12-21T14:05:00Z"), new Date("2026-12-21T15:05:00Z"))).toBe(false);
    expect(isDue(s, null, new Date("2026-12-22T14:05:00Z"))).toBe(false); // Tuesday
    expect(isDue(s, new Date("2026-12-14T14:05:00Z"), new Date("2026-12-21T14:05:00Z"))).toBe(true);
  });

  it("sends a daily dashboard once a day", () => {
    const s = { freq: "daily" as const, hour: 8, tz: "UTC", recipients: [A] };
    expect(isDue(s, new Date("2026-12-20T08:10:00Z"), new Date("2026-12-21T08:05:00Z"))).toBe(true);
    expect(isDue(s, new Date("2026-12-21T08:05:00Z"), new Date("2026-12-21T12:00:00Z"))).toBe(false);
    expect(scheduleText(s)).toBe("Daily, 8 AM UTC · 1 person");
  });
});

describe("describeQuery", () => {
  it("names simple filters and gives up on ids", async () => {
    const { describeQuery } = await import("@/lib/dashboards");
    expect(describeQuery("")).toBe("All requests");
    expect(describeQuery("type=bug&tier=enterprise&t=6m")).toBe("Bugs from enterprise accounts");
    expect(describeQuery("account=11111111-1111-1111-1111-111111111111")).toBeNull();
  });
});
