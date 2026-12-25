import { describe, expect, it } from "vitest";
import { assistantOf, firstAsks, OPTIONS, QUESTIONS, readSetup, replyPlace, returnStep, stepFrom } from "@/lib/setup";
import { customerNotifyPlan } from "@/lib/notify/customer-plan";
import { connectProblem } from "@/app/(app)/settings/integrations/banners";

describe("the get started guide", () => {
  const none = { feedback: false, revenue: false, work: false };

  it("opens on the first question that isn't settled, and on the step in the address", () => {
    expect(stepFrom(undefined, none)).toBe(1);
    expect(stepFrom(undefined, { ...none, feedback: true })).toBe(2);
    expect(stepFrom(undefined, { feedback: true, revenue: true, work: true })).toBe(4);
    expect(stepFrom("3", none)).toBe(3);
    for (const bad of ["0", "6", "2x", "../"]) expect(stepFrom(bad, none)).toBe(1);
  });

  it("keeps only answers it offers", () => {
    expect(readSetup({ feedback: "slack", revenue: "bogus", work: "none", finishedAt: "2026-12-25T00:00:00Z" }))
      .toEqual({ feedback: "slack", work: "none", finishedAt: "2026-12-25T00:00:00Z" });
    expect(readSetup(null)).toEqual({});
  });

  it("comes back from a provider to a step of the guide, and to nothing else", () => {
    expect(returnStep("a=b; crumb_start_step=2; c=d")).toBe("2");
    for (const c of [null, "", "crumb_start_step=9", "xcrumb_start_step=1", "crumb_start_step=1/evil"]) expect(returnStep(c)).toBeNull();
  });

  it("offers to email only customers it could reach", () => {
    expect(replyPlace("intercom")).toBe("You reply in Intercom");
    // GitHub and Discord authors have no address, and portal posts always email.
    for (const v of ["github", "discord", "none", undefined]) expect(replyPlace(v)).toBeNull();
  });

  it("writes no dashes into what people read", () => {
    for (const q of QUESTIONS) for (const o of OPTIONS[q]) expect(o.label).not.toMatch(/[–—]/);
  });

  it("explains a failed connection and says nothing about one that worked", () => {
    expect(connectProblem("slack", "connected", true)).toBeNull();
    expect(connectProblem("jira", "pick_site", true)).toBeNull();
    expect(connectProblem("linear", "error_access_denied", true)).toBe("Connecting Linear was cancelled, so nothing changed.");
  });
});

describe("the assistant that connected", () => {
  it("is told by the address it returns to before the name it gives itself", () => {
    expect(assistantOf("Claude", ["https://claude.ai/api/mcp/auth_callback"])).toBe("claude");
    expect(assistantOf("Claude", ["https://chatgpt.com/connector_platform_oauth_redirect"])).toBe("chatgpt");
    expect(assistantOf("Claude Code (crumb)", ["http://localhost:51234/callback"])).toBe("claude_code");
    expect(assistantOf("Claude", ["http://localhost:51234/callback"])).toBe("other");
    expect(assistantOf("x", ["not a url"])).toBe("other");
  });
  it("offers ChatGPT nothing it has no tool for", () => {
    expect(firstAsks("claude").join(" ")).toMatch(/Import.*Invite/);
    expect(firstAsks("chatgpt").join(" ")).not.toMatch(/import|invite/i);
  });
});

describe("emailing customers from other tools", () => {
  const person = {
    submitterEmail: "ana@acme.test", unsubscribedAll: false, notifyReplies: true, notifyStatus: true, emailConfigured: true,
  };
  it("is off until the workspace turns it on", () => {
    expect(customerNotifyPlan({ ...person, source: "intercom" }).status).toEqual({ willEmail: false, reason: "source" });
    expect(customerNotifyPlan({ ...person, source: "intercom", emailOthers: true }).status).toEqual({ willEmail: true });
  });
  it("still honors an unsubscribe and a missing address", () => {
    expect(customerNotifyPlan({ ...person, source: "slack", emailOthers: true, unsubscribedAll: true }).status).toEqual({ willEmail: false, reason: "unsubscribed" });
    expect(customerNotifyPlan({ ...person, source: "slack", emailOthers: true, submitterEmail: "x@slack.invalid" }).status).toEqual({ willEmail: false, reason: "no_email" });
  });
});
