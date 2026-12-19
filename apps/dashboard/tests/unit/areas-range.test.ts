import { describe, expect, it } from "vitest";
import { resolveRange, rangeText } from "@/lib/areas-range";

const now = new Date("2026-12-19T15:00:00Z");
const d = (s: string) => new Date(`${s}T00:00:00Z`);

describe("resolveRange", () => {
  it("defaults to all", () => {
    expect(resolveRange({}, now)).toEqual({ key: "all" });
    expect(resolveRange({ t: "nope" }, now)).toEqual({ key: "all" });
  });
  it("last quarter is the previous calendar quarter", () => {
    expect(resolveRange({ t: "lq" }, now)).toEqual({ key: "lq", since: d("2026-07-01"), until: d("2026-10-01") });
    expect(resolveRange({ t: "lq" }, new Date("2026-02-10T00:00:00Z"))).toEqual({ key: "lq", since: d("2025-10-01"), until: d("2026-01-01") });
  });
  it("months back clamp to the month's last day", () => {
    expect(resolveRange({ t: "3m" }, now).since).toEqual(d("2026-09-19"));
    expect(resolveRange({ t: "12m" }, now).since).toEqual(d("2025-12-19"));
    expect(resolveRange({ t: "3m" }, new Date("2026-05-31T09:00:00Z")).since).toEqual(d("2026-02-28"));
  });
  it("custom days are inclusive, swapped when reversed, and win over t", () => {
    expect(resolveRange({ t: "3m", from: "2026-12-01", to: "2026-11-01" }, now))
      .toEqual({ key: "custom", since: d("2026-11-01"), until: d("2026-12-02"), from: "2026-11-01", to: "2026-12-01" });
    expect(resolveRange({ from: "2026-11-01" }, now)).toEqual({ key: "custom", since: d("2026-11-01"), until: undefined, from: "2026-11-01", to: undefined });
    expect(resolveRange({ from: "11/01/2026" }, now)).toEqual({ key: "all" });
  });
  it("describes the range", () => {
    expect(rangeText(resolveRange({ t: "lq" }, now))).toBe("Jul 1, 2026 to Sep 30, 2026");
    expect(rangeText(resolveRange({}, now))).toBeNull();
  });
});
