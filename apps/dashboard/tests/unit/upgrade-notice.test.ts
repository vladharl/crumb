import { describe, it, expect, vi } from "vitest";
import type { Feature } from "@/lib/entitlements";

// The notice only reads the session when no role is passed; these tests pass it.
vi.mock("@/lib/server", () => ({ getActiveSession: vi.fn() }));

import { usagePercent, usageResetsAt } from "@/lib/usage";
import { aiUsageCopy, upgradeNoticeCopy } from "@/components/UpgradeNotice";

describe("AI usage read helpers", () => {
  it("floors the percent so 80% never shows early, and tops out at 100", () => {
    expect(usagePercent(1_599, 2_000)).toBe(79);
    expect(usagePercent(1_600, 2_000)).toBe(80);
    expect(usagePercent(1_999, 2_000)).toBe(99);
    expect(usagePercent(2_000, 2_000)).toBe(100);
    expect(usagePercent(2_400, 2_000)).toBe(100); // cap lowered mid-month
    expect(usagePercent(0, 0)).toBe(100);
  });

  it("resets on the first of next UTC month, across the year end", () => {
    expect(usageResetsAt(new Date("2026-10-07T15:00:00Z")).toISOString()).toBe("2026-11-01T00:00:00.000Z");
    expect(usageResetsAt(new Date("2026-12-31T23:59:59Z")).toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });
});

describe("upgrade notice by role", () => {
  it("names the unlocking plan; admins get See plans with it preselected", () => {
    expect(upgradeNoticeCopy("ai", true)).toEqual({
      text: "The Team plan adds 2,000 AI actions a month.",
      hint: null,
      href: "/settings/billing?plan=team",
      action: "See plans",
    });
    expect(upgradeNoticeCopy("session_record", true).href).toBe("/settings/billing?plan=growth");
  });

  it("says Change plan to a subscribed admin, whose billing page offers the plans above theirs", () => {
    expect(upgradeNoticeCopy("session_record", true, true)).toMatchObject({
      href: "/settings/billing?plan=growth",
      action: "Change plan",
    });
  });

  it("points everyone else at an admin, with no billing link", () => {
    expect(upgradeNoticeCopy("integrations", false)).toMatchObject({
      text: "The Team plan adds one-click Linear, Jira and GitHub, plus CRM sync and feedback connectors.",
      hint: "Ask an admin to upgrade.",
      href: null,
    });
  });

  it("never uses an em-dash", () => {
    const features: Feature[] = ["ai", "ai_agents", "fix", "auto_fix", "slack", "integrations", "session_record", "usage_analytics"];
    for (const f of features) for (const admin of [true, false]) {
      expect(upgradeNoticeCopy(f, admin).text).not.toContain("—");
    }
  });
});

describe("AI usage notice", () => {
  const resets = new Date("2026-11-01T00:00:00Z");

  it("stays quiet under 80%", () => {
    expect(aiUsageCopy(79, resets, true, "team")).toBeNull();
  });

  it("warns from 80% and pauses at 100%, with the reset date", () => {
    // The date drops its year only within the current year, so pin "now".
    vi.useFakeTimers({ now: new Date("2026-10-15T12:00:00Z") });
    try {
      expect(aiUsageCopy(85, resets, false, "team")?.text).toBe("You've used 85% of this month's AI actions. Resets 1 Nov.");
      expect(aiUsageCopy(100, resets, false, "team")?.text).toBe("AI is paused until 1 Nov.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives Free and Team admins the upgrade path, and nobody else", () => {
    expect(aiUsageCopy(100, resets, true, "free")).toMatchObject({ href: "/settings/billing", action: "See plans" });
    expect(aiUsageCopy(100, resets, true, "team")).toMatchObject({ href: "/settings/billing", action: "Change plan" });
    expect(aiUsageCopy(85, resets, true, "team")?.href).toBe("/settings/billing");
    expect(aiUsageCopy(100, resets, false, "team")?.href).toBeNull();
    expect(aiUsageCopy(100, resets, false, "growth")).toMatchObject({ hint: null, href: null });
  });

  it("points Growth admins at a person for higher limits, never at billing", () => {
    // Growth is the top plan: no plan to buy, so no billing link.
    expect(aiUsageCopy(100, resets, true, "growth", "help@crumb.test")).toMatchObject({
      hint: null,
      href: "mailto:help@crumb.test",
      action: "Contact us for higher limits",
    });
    expect(aiUsageCopy(85, resets, true, "growth", null)).toMatchObject({ hint: "Contact us for higher limits.", href: null });
  });
});
