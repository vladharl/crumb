import { describe, expect, it } from "vitest";
import { orList, ruleName, ruleWhen } from "@/lib/flow/sentence";

const areas = [{ value: "a1", label: "Mail" }];

describe("a rule in plain words", () => {
  it("joins a list the way people say it", () => {
    expect(orList([])).toBe("");
    expect(orList(["a"])).toBe("a");
    expect(orList(["a", "b"])).toBe("a or b");
    expect(orList(["a", "b", "c"])).toBe("a, b or c");
  });
  it("says every condition once", () => {
    expect(ruleWhen({}, areas)).toBe("Every new request");
    expect(ruleWhen({ types: ["bug"], sources: ["zendesk", "intercom"] }, areas)).toBe("Bugs from Zendesk or Intercom");
    expect(ruleWhen({ types: ["bug", "idea"], areaIds: ["a1"], keywords: ["refund"] }, areas)).toBe("Bugs or ideas in Mail that mention refund");
    expect(ruleWhen({ keywords: ["audit", "regulator"] }, areas)).toBe("Requests that mention audit or regulator");
  });
  it("names an area that is gone and a source it doesn't know", () => {
    expect(ruleWhen({ areaIds: ["x"], sources: ["carrier-pigeon"] }, areas)).toBe("Requests in a removed area from carrier-pigeon");
  });
  it("calls a rule by what it takes and where it goes", () => {
    expect(ruleName({ types: ["bug"] }, "Support")).toBe("Bugs to Support");
    expect(ruleName({ sources: ["portal"] }, null)).toBe("Ideas portal");
    expect(ruleName({ keywords: ["refund"] }, "Billing")).toBe("Refund to Billing");
    expect(ruleName({ keywords: ["x".repeat(100)] }, "Billing").length).toBeLessThanOrEqual(80);
  });
});
