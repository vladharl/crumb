import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Zendesk takes no new connections for now. A workspace that already has one
// can still update it, sync it and disconnect it.

const s = vi.hoisted(() => ({
  connected: [] as Array<{ provider: string }>, upsert: vi.fn(), remove: vi.fn(), count: vi.fn(async () => 3),
}));
vi.mock("@/lib/server", () => ({ getActiveSession: async () => ({ workspace: { id: "ws-1" }, user: { id: "u-1" } }) }));
vi.mock("@/lib/permissions", () => ({ may: () => true }));
vi.mock("@/lib/entitlements", () => ({ integrationsAllowed: () => true }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/integrations/feedback/connections", () => ({
  listConnections: async () => s.connected, upsertConnection: s.upsert, removeConnection: s.remove,
}));
vi.mock("@/lib/integrations/feedback", () => ({
  isFeedbackProvider: (p: string) => ["zendesk", "freshdesk"].includes(p), getFeedbackAdapter: () => ({ count: s.count }),
}));
vi.mock("@/lib/integrations/feedback/sync", () => ({ MANUAL_RUN_BUDGET_MS: 1, syncFeedbackSource: vi.fn() }));
vi.mock("@/lib/integrations/feedback/intercom-revenue", () => ({ syncIntercomArr: vi.fn() }));
vi.mock("@/lib/integrations/feedback/pendo-usage", () => ({ syncPendoUsage: vi.fn() }));

import {
  connectFeedbackSource, disconnectFeedbackSource, estimateFeedbackBacklog,
} from "@/app/(app)/settings/integrations/FeedbackConnectorsActions";
import { offeredOptions } from "@/lib/integrations/feedback/offered";

const fields = { subdomain: "acme", email: "agent@acme.com", apiToken: "tok" };

beforeEach(() => { s.connected = []; });
afterEach(() => vi.clearAllMocks());

describe("a connector that isn't offered", () => {
  it("refuses a new connection, before the provider is called", async () => {
    expect(await estimateFeedbackBacklog("zendesk", fields, 7)).toEqual({ ok: false, error: "not_offered" });
    expect(await connectFeedbackSource("zendesk", fields, 7)).toEqual({ ok: false, error: "not_offered" });
    expect(s.count).not.toHaveBeenCalled();
    expect(s.upsert).not.toHaveBeenCalled();
  });

  it("still updates and disconnects one that exists", async () => {
    s.connected = [{ provider: "zendesk" }];
    expect(await connectFeedbackSource("zendesk", fields)).toMatchObject({ ok: true });
    expect(s.upsert).toHaveBeenCalledOnce();
    expect(await disconnectFeedbackSource("zendesk")).toEqual({ ok: true });
    expect(s.remove).toHaveBeenCalledWith("ws-1", "zendesk");
  });

  it("leaves the other connectors alone", async () => {
    expect(await connectFeedbackSource("freshdesk", { domain: "acme", apiKey: "k" }, 7)).toMatchObject({ ok: true });
  });

  it("shows in a list of sources only where the workspace uses it", () => {
    const options = [{ value: "slack" }, { value: "zendesk" }];
    expect(offeredOptions(options, [])).toEqual([{ value: "slack" }]);
    expect(offeredOptions(options, ["zendesk"])).toEqual(options);
  });
});
