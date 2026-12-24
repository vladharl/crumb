import { afterEach, describe, expect, it, vi } from "vitest";
import type { Workspace } from "@crumb/db";

// Every gated feature on every plan, through the gate the app itself asks
// (not only the plan table), so a gate that forgets the plan shows up here.

vi.mock("@/lib/ai/aistack", async (orig) => ({ ...(await orig<object>()), aistackConfigured: () => true }));
vi.mock("@/lib/ai/fix", () => ({ FIX_MODEL: "t", fixConfigured: () => true, fixChat: async () => null }));
vi.mock("@/lib/ai/agent", () => ({ AGENT_MODEL: "t", agentAiConfigured: () => true, agentAsk: async () => null }));
vi.mock("@/lib/ai/signals", () => ({ signalsAiConfigured: () => true, readSignals: async () => null, nameTopic: async () => null }));
vi.mock("@/lib/ai/transcribe", () => ({ transcribeConfigured: () => true, transcribeAudio: async () => null }));
vi.mock("@/lib/ai/embeddings", () => ({ EMBEDDINGS_MODEL: "t", EMBEDDINGS_DIM: 1024, embeddingsConfigured: () => true, embedText: async () => null, embedBatch: async () => [] }));

const { hasFeature, integrationsAllowed, slackAllowed, usageAnalyticsAllowed, workspacePlan } = await import("@/lib/entitlements");
const { aiCap, replayBytesCap, usageEventsCap } = await import("@/lib/usage");
const { autoFixAvailable, fixAvailable } = await import("@/lib/fix/run");
const { agentOn } = await import("@/lib/agent/heartbeat");
const { signalsAiReady } = await import("@/lib/signals/process");
const { ssoEntitled, scimEntitled } = await import("@/lib/sso-gate");
const { phiEntitled } = await import("@/lib/privacy/phi-gate");
const { voiceOn } = await import("@/lib/voice");

const DAY = 86_400_000;
const ws = (v: Partial<Workspace>) => ({
  id: "00000000-0000-0000-0000-000000000000", planId: "free", subscriptionStatus: null, trialEndsAt: null, programGrant: null,
  enterprise: false, aiDisabled: false, aiOffSources: null, agent: null, redactKinds: [], githubAppInstallId: "1", ...v,
}) as unknown as Workspace;

const PLANS: Record<string, Workspace> = {
  free: ws({}),
  trial: ws({ trialEndsAt: new Date(Date.now() + 14 * DAY) }),
  program: ws({ trialEndsAt: new Date(Date.now() + 365 * DAY), programGrant: "oss:acme/app" }),
  team: ws({ planId: "team", subscriptionStatus: "active" }),
  growth: ws({ planId: "growth", subscriptionStatus: "active" }),
  enterprise: ws({ planId: "growth", subscriptionStatus: "active", enterprise: true }),
  // Back on Free, whatever the row still says.
  canceled: ws({ planId: "growth", subscriptionStatus: "canceled", trialEndsAt: new Date(Date.now() - DAY) }),
};

const GATES: Record<string, (w: Workspace) => boolean> = {
  "AI on new requests, drafts, Ask, summaries": (w) => hasFeature(w, "ai"),
  "voice notes": (w) => voiceOn(w),
  Slack: slackAllowed,
  "chat assistant": (w) => hasFeature(w, "ai_agents"),
  topics: signalsAiReady,
  "background reviewer": agentOn,
  "Fix with AI": fixAvailable,
  "auto-fix": autoFixAvailable,
  "trackers, CRM and support tools": integrationsAllowed,
  "usage events": usageAnalyticsAllowed,
  "session replay": (w) => hasFeature(w, "session_record"),
  "SSO": ssoEntitled,
  "SCIM": scimEntitled,
  "health protection": phiEntitled,
};

const FREE = ["AI on new requests, drafts, Ask, summaries", "voice notes", "Slack"];
const TEAM = [...FREE, "chat assistant", "topics", "background reviewer", "Fix with AI", "trackers, CRM and support tools", "usage events"];
const GROWTH = [...TEAM, "auto-fix", "session replay"];
const OPEN: Record<string, string[]> = {
  free: FREE, canceled: FREE, trial: TEAM, program: TEAM, team: TEAM, growth: GROWTH,
  enterprise: [...GROWTH, "SSO", "SCIM", "health protection"],
};

afterEach(() => vi.unstubAllEnvs());

describe("what each plan opens on Crumb Cloud", () => {
  it.each(Object.keys(PLANS))("%s", (plan) => {
    vi.stubEnv("CRUMB_TIER", "cloud");
    const open = Object.keys(GATES).filter((g) => GATES[g]!(PLANS[plan]!));
    expect(open.sort()).toEqual([...OPEN[plan]!].sort());
  });

  it("gives each plan its allowances", () => {
    vi.stubEnv("CRUMB_TIER", "cloud");
    const MB = 1024 * 1024;
    const caps = Object.fromEntries(Object.entries(PLANS).map(([k, w]) => [k, [aiCap(w), usageEventsCap(w), replayBytesCap(w) / MB]]));
    expect(caps).toEqual({
      free: [50, 0, 0], canceled: [50, 0, 0],
      trial: [300, 500_000, 0], program: [2_000, 500_000, 0], team: [2_000, 500_000, 0],
      growth: [10_000, 2_000_000, 5_120], enterprise: [10_000, 2_000_000, 5_120],
    });
  });

  it("turns all AI off, on any plan, with the workspace's switch", () => {
    vi.stubEnv("CRUMB_TIER", "cloud");
    const off = { ...PLANS.enterprise!, aiDisabled: true };
    expect(workspacePlan(off)).toBe("growth");
    expect(["AI on new requests, drafts, Ask, summaries", "voice notes", "chat assistant", "topics", "background reviewer", "Fix with AI", "auto-fix"].filter((g) => GATES[g]!(off))).toEqual([]);
  });

  it("keeps AI off on self-host, with every integration open", () => {
    vi.stubEnv("CRUMB_TIER", "self_host");
    const w = PLANS.free!;
    expect(Object.keys(GATES).filter((g) => GATES[g]!(w)).sort()).toEqual(["Slack", "trackers, CRM and support tools", "usage events"]);
    expect(aiCap(w)).toBe(0);
  });
});
