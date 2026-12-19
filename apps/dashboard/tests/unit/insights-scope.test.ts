import { describe, it, expect } from "vitest";
import { filterCount, insightsHref, parseScope, requestsHref, scopeQuery } from "@/lib/insights/scope";
import { insightSection, isSpike } from "@/lib/insights/digest";

const NOW = new Date("2026-12-19T12:00:00Z");

describe("parseScope", () => {
  it("defaults to the overview over 3 months with no filters", () => {
    const s = parseScope({}, NOW);
    expect(s.section).toBe("overview");
    expect(s.range.key).toBe("3m");
    expect(filterCount(s)).toBe(0);
    expect(insightsHref(s)).toBe("/insights");
  });

  it("drops junk from a hand-edited URL", () => {
    const s = parseScope({ v: "nope", tier: "huge", account: "x'; drop", source: "ZEN DESK", cmp: "tier:gold", split: "x" }, NOW);
    expect(s.section).toBe("overview");
    expect(s.tier).toBeNull();
    expect(s.account).toBeNull();
    expect(s.source).toBeNull();
    expect(s.cmp).toBeNull();
    expect(s.split).toBe("none");
  });

  it("round-trips filters through the query string", () => {
    const sp = { v: "revenue", t: "12m", account: "0b6f7c2e-9a51-4d8e-8f3a-2c1d5e7a9b10", tier: "enterprise", type: "bug", source: "zendesk", rank: "accounts", cmp: "all" };
    const s = parseScope(sp, NOW);
    const again = parseScope(Object.fromEntries(new URLSearchParams(scopeQuery(s))), NOW);
    expect(again).toEqual(s);
    expect(filterCount(s)).toBeGreaterThan(0);
  });

  it("keeps a custom date range", () => {
    const s = parseScope({ from: "2026-10-01", to: "2026-10-31" }, NOW);
    expect(s.range.key).toBe("custom");
    expect(scopeQuery(s)).toBe("from=2026-10-01&to=2026-10-31");
  });

  it("drill-down links keep filters and drop the section", () => {
    const s = parseScope({ v: "loop", tier: "smb" }, NOW);
    const href = requestsHref(s, "open", { status: "planned" });
    expect(href.startsWith("/insights/requests?")).toBe(true);
    const q = new URLSearchParams(href.split("?")[1]);
    expect(q.get("tier")).toBe("smb");
    expect(q.get("v")).toBeNull();
    expect(q.get("m")).toBe("open");
    expect(q.get("status")).toBe("planned");
  });
});

describe("insight digest", () => {
  const week = { cur: 0, prev: 0, closed: 0, untold: 0, topTitle: null, topShortId: null, topAccounts: 0 };

  it("says nothing on a quiet week", () => {
    expect(insightSection(week, null)).toBeNull();
  });

  it("compares with the week before and names the most asked request", () => {
    const s = insightSection({ ...week, cur: 7, prev: 4, untold: 2, topShortId: "FB-9", topTitle: "SSO", topAccounts: 3 }, "https://x.test");
    expect(s?.heading).toBe("Insights this week");
    expect(s?.lines[0].title).toBe("7 new requests (+3 on the week before)");
    expect(s?.lines.some(l => l.shortId === "FB-9" && l.url === "https://x.test/thread/FB-9")).toBe(true);
  });

  it("flags a spike only at 5+ and twice the usual week", () => {
    expect(isSpike(4, 0)).toBe(false);
    expect(isSpike(5, 0)).toBe(true);
    expect(isSpike(8, 20)).toBe(false);
    expect(isSpike(10, 20)).toBe(true);
  });
});
