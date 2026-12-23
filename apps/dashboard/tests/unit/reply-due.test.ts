import { describe, expect, it } from "vitest";
import { answerDueMs, dueText } from "@/lib/reply-due";

const H = 3_600_000;
const now = Date.UTC(2026, 5, 10, 12);

describe("when an answer is due", () => {
  it("counts from the customer's last message", () => {
    expect(answerDueMs({ sinceMs: now, targetHours: 8 })).toBe(now + 8 * H);
  });
  it("keeps the first answer's own due time, and drops it once answered", () => {
    expect(answerDueMs({ sinceMs: now, targetHours: 8, firstDueMs: now + H })).toBe(now + H);
    expect(answerDueMs({ sinceMs: now, targetHours: 8, firstDueMs: now - 99 * H, answeredBefore: true })).toBe(now + 8 * H);
  });
  it("has no due time without a target", () => {
    expect(answerDueMs({ sinceMs: now, targetHours: null })).toBeNull();
  });
  it("says it in words", () => {
    expect(dueText(now + 3 * H, now)).toEqual({ text: "Due in 3h", late: false });
    expect(dueText(now - 50 * H, now)).toEqual({ text: "Late by 2d", late: true });
  });
});
