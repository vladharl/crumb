import { describe, expect, it } from "vitest";
import { riskReasons } from "@/lib/insights/risk-words";

const base = { riskLevel: "high" as const, avgSentiment: null, sentimentTrend: null, openSevereCount: 0, wentQuiet: false, activityTrend: null };

describe("riskReasons", () => {
  it("names the signals that set the level, two at most, most serious first", () => {
    expect(riskReasons({ ...base, openSevereCount: 2, wentQuiet: true, avgSentiment: -0.5 })).toEqual(["2 serious problems open", "stopped using the product"]);
    expect(riskReasons({ ...base, openSevereCount: 1, riskLevel: "medium" })).toEqual(["1 serious problem open"]);
    expect(riskReasons({ ...base, avgSentiment: -0.4 })).toEqual(["unhappy messages"]);
    expect(riskReasons({ ...base, riskLevel: "medium", avgSentiment: 0.1, sentimentTrend: -0.1, activityTrend: -3 })).toEqual(["messages less happy than last month", "using it less than last month"]);
  });

  it("gives every account above low a reason, and a low one none", () => {
    for (const r of [{ avgSentiment: -0.05 }, { sentimentTrend: -0.4 }, { openSevereCount: 1 }, { wentQuiet: true }, { activityTrend: -1 }]) {
      expect(riskReasons({ ...base, ...r }).length).toBeGreaterThan(0);
    }
    expect(riskReasons({ ...base, riskLevel: "low", openSevereCount: 0, avgSentiment: 0.4 })).toEqual([]);
  });
});
