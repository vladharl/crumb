import { describe, expect, it, vi } from "vitest";

vi.mock("@crumb/db", () => ({ db: {} }));

import { answerFrom, type DemoAsk } from "@/lib/ask-demo";
import { DEMO_EXAMPLES, demoTopic, viewQuestions } from "@/lib/ask-questions";

const ask = (n: number, o: Partial<DemoAsk> = {}): DemoAsk => ({
  shortId: `FB-${n}`, title: `Request ${n}`, type: "idea", status: "open", group: `FB-${n}`, days: n, area: "Mail",
  account: "Big Co", submittedBy: "Big Co", arr: 20_000_000, renewal: "2027-01-13", ...o,
});

describe("demo questions", () => {
  it("knows every question the demo suggests, for one account too", () => {
    for (const q of [...DEMO_EXAMPLES, ...viewQuestions()]) expect(demoTopic(q), q).not.toBeNull();
    for (const q of viewQuestions(" for Cedar & Pine Law")) expect(demoTopic(q)?.account, q).toBe("cedar & pine law");
  });
  it("knows no other question", () => {
    expect(demoTopic("What's the weather?")).toBeNull();
    expect(demoTopic("What do customers ask for most in Mail?")).toBeNull();
  });
});

describe("demo answers", () => {
  it("names the enterprise account with the oldest open request first", () => {
    const r = answerFrom("waiting", [
      ask(9, { account: "Small", arr: 100 }), ask(8, { status: "shipped" }), ask(7, { status: "deferred" }),
      ask(5, { account: "Other" }), ask(3), ask(2),
    ], null);
    expect(r.answer).toMatch(/^The longest wait is Other \(\$200k ARR\), 5 days for "Request 5" \[FB-5\]\. Next: Big Co/);
    expect(r.citations.map((c) => c.shortId)).toEqual(["FB-5", "FB-3"]);
  });
  it("counts the customers merged into a bug once each", () => {
    const r = answerFrom("bugs", [
      ask(1, { type: "bug" }), ask(2, { type: "bug", account: "B" }),
      ask(3, { type: "bug", status: "duplicate", group: "FB-2", account: "C" }), ask(4, { type: "bug", status: "duplicate", group: "FB-2", account: "C" }),
    ], null);
    expect(r.answer).toContain('"Request 2" [FB-2] (2 customers, $400k ARR)');
    expect(r.citations[0]!.shortId).toBe("FB-2");
  });
  it("keeps to the account asked about", () => {
    const rows = [ask(1), ask(2, { account: "Small", submittedBy: "Small", arr: 100 })];
    expect(answerFrom("waiting", rows, "small").citations.map((c) => c.shortId)).toEqual(["FB-2"]);
    expect(answerFrom("most", rows, "nobody").answer).toBe("Nothing open matches that right now.");
  });
});
