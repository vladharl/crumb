import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Workspace } from "@crumb/db";

const state = vi.hoisted(() => ({ email: true }));
vi.mock("@/lib/email", () => ({ emailConfigured: () => state.email }));
vi.mock("@/lib/demo", () => ({ isDemo: (w: { slug: string }) => w.slug === "demo" }));
import { offNotices } from "@/lib/off-notice";

const ws = (over: object = {}) => ({ slug: "acme", integrationAlerts: null, slackBotToken: null, ...over }) as unknown as Workspace;
const dropped = { slack: { at: "2026-06-01T00:00:00Z", reason: "revoked" }, jira: { at: "2026-06-01T00:00:00Z", reason: "revoked" } };

describe("what is off", () => {
  beforeEach(() => { state.email = true; });

  it("says nothing while everything works, or when a tool was never connected", () => {
    expect(offNotices(ws(), true)).toEqual([]);
  });
  it("tells an admin where to fix email, and others who can", () => {
    state.email = false;
    expect(offNotices(ws(), true)[0]).toMatchObject({ key: "email", href: "/settings", action: expect.stringMatching(/^(Fix it|Email settings)$/) });
    const [other] = offNotices(ws(), false);
    expect(other!.href).toBeUndefined();
    expect(other!.text).toMatch(/^Customer email is off\..+(admin|support)/);
  });
  it("puts dropped tools on one line", () => {
    const list = offNotices(ws({ integrationAlerts: dropped }), true);
    expect(list).toHaveLength(1);
    expect(list[0]!.text).toMatch(/Slack and Jira|Jira and Slack/);
    expect(list[0]!.action).toBe("Reconnect");
  });
  it("stays out of the public demo", () => {
    state.email = false;
    expect(offNotices(ws({ slug: "demo" }), true)).toEqual([]);
  });
});
