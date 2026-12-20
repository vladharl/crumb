import { describe, expect, it } from "vitest";
import { firstMatch, parseKeywords, reminderStage, replyDue, ruleMatches, type RoutableItem } from "@/lib/routing";
import { needsOwner, needsReason } from "@/lib/workflow";

const item = (over: Partial<RoutableItem> = {}): RoutableItem => ({
  title: "Receipt printer goes offline", body: "Every lunch rush the POS loses the printer.", type: "bug", source: "zendesk", areaPath: ["sub", "area", "theme"], ...over,
});

describe("ruleMatches", () => {
  it("matches every condition it sets, any of each list", () => {
    expect(ruleMatches({ types: ["bug"], keywords: ["printer"] }, item())).toBe(true);
    expect(ruleMatches({ types: ["idea"] }, item())).toBe(false);
    expect(ruleMatches({ sources: ["widget"] }, item())).toBe(false);
    expect(ruleMatches({ sources: ["widget"] }, item({ source: null }))).toBe(true);
    expect(ruleMatches({ areaIds: ["theme"] }, item())).toBe(true);
    expect(ruleMatches({ areaIds: ["other"] }, item())).toBe(false);
  });
  it("matches keywords as whole words, case ignored", () => {
    expect(ruleMatches({ keywords: ["POS"] }, item())).toBe(true);
    expect(ruleMatches({ keywords: ["pos"] }, item({ title: "Post a reply", body: "" }))).toBe(false);
    expect(ruleMatches({ keywords: ["lunch rush"] }, item())).toBe(true);
  });
  it("an empty rule matches everything", () => {
    expect(ruleMatches({}, item())).toBe(true);
  });
});

describe("firstMatch", () => {
  const rules = [
    { id: "b", position: 1, enabled: true, match: { types: ["bug"] } },
    { id: "a", position: 0, enabled: false, match: {} },
    { id: "c", position: 2, enabled: true, match: {} },
  ];
  it("takes the first enabled match in order", () => {
    expect(firstMatch(rules, item())?.id).toBe("b");
    expect(firstMatch(rules, item({ type: "idea" }))?.id).toBe("c");
  });
});

describe("timers", () => {
  const created = new Date("2026-12-20T00:00:00Z");
  it("sets a due date only with a target", () => {
    expect(replyDue(created, 4)?.toISOString()).toBe("2026-12-20T04:00:00.000Z");
    expect(replyDue(created, null)).toBeNull();
  });
  it("reminds at 80% and when overdue", () => {
    const due = replyDue(created, 10)!;
    expect(reminderStage(created, due, created.getTime() + 7 * 3_600_000)).toBe(0);
    expect(reminderStage(created, due, created.getTime() + 8 * 3_600_000)).toBe(1);
    expect(reminderStage(created, due, created.getTime() + 10 * 3_600_000)).toBe(2);
  });
  it("parses keywords", () => {
    expect(parseKeywords("refund, printer\noffline, printer,")).toEqual(["refund", "printer", "offline"]);
  });
});

describe("decision log", () => {
  it("keeps today's rules when off", () => {
    expect(needsReason("planned", false)).toBe(false);
    expect(needsReason("declined", false)).toBe(true);
    expect(needsOwner("declined", false)).toBe(false);
  });
  it("asks for a reason and owner on planned, set aside and won't ship when on", () => {
    for (const s of ["planned", "deferred", "declined"]) {
      expect(needsReason(s, true)).toBe(true);
      expect(needsOwner(s, true)).toBe(true);
    }
    expect(needsReason("progress", true)).toBe(false);
    expect(needsOwner("duplicate", true)).toBe(false);
  });
});
