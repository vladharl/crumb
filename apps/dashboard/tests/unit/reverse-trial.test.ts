import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/tier", () => ({ isCloud: () => true, isSelfHost: () => false }));
vi.mock("@/lib/stripe", () => ({ isActiveStatus: (s: string | null) => s === "active" || s === "trialing" || s === "past_due" }));

const { hasFeature, inTrial, workspacePlan } = await import("@/lib/entitlements");

const future = new Date(Date.now() + 3 * 86_400_000);
const past = new Date(Date.now() - 86_400_000);

describe("reverse trial", () => {
  it("counts as Team with AI while the trial runs", () => {
    const ws = { planId: "free", subscriptionStatus: null, trialEndsAt: future };
    expect(inTrial(ws)).toBe(true);
    expect(workspacePlan(ws)).toBe("team");
    expect(hasFeature(ws, "ai")).toBe(true);
    expect(hasFeature(ws, "session_record")).toBe(false);
  });
  it("falls back to Free when the trial is over", () => {
    const ws = { planId: "free", subscriptionStatus: "canceled", trialEndsAt: past };
    expect(inTrial(ws)).toBe(false);
    expect(workspacePlan(ws)).toBe("free");
  });
  it("lets a paid plan win over the trial", () => {
    const ws = { planId: "growth", subscriptionStatus: "active", trialEndsAt: future };
    expect(inTrial(ws)).toBe(false);
    expect(workspacePlan(ws)).toBe("growth");
  });
  it("ignores a row without trial fields", () => {
    expect(workspacePlan({ planId: "free", subscriptionStatus: null, trialEndsAt: null })).toBe("free");
  });
});
