import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { auditEvents, db, workspaces, type Workspace } from "@crumb/db";
import { recordAudit } from "@/lib/audit";
import { connectFailed, reportUnfinished, syncFailed } from "@/lib/integrations/connect-log";

// The operator hears about a failed connection by email: once per failure and
// day, and also when the admin never came back from the tool.

const { send } = vi.hoisted(() => ({ send: vi.fn(async (_m: Record<string, unknown>) => {}) }));
vi.mock("@/lib/email", async (orig) => ({ ...(await orig<typeof import("@/lib/email")>()), sendConnectionFailure: send }));

let ws: Workspace;
const started = (tool: string, minutesAgo: number) => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() - minutesAgo * 60_000 });
  return recordAudit(ws.id, { action: "integration.connect_started", actor: { type: "system", label: "t" }, target: { type: "integration", label: tool } })
    .finally(() => vi.useRealTimers());
};
const failures = () => db.select().from(auditEvents).where(and(eq(auditEvents.workspaceId, ws.id), eq(auditEvents.action, "integration.connect_failed")));
const mine = () => send.mock.calls.map(c => c[0]).filter(m => m.slug === ws.slug);

describe("connection failure emails", () => {
  beforeAll(() => { vi.stubEnv("CRUMB_OPS_EMAIL", "ops@example.test"); });
  afterAll(() => { vi.unstubAllEnvs(); });
  beforeEach(async () => {
    send.mockClear();
    [ws] = (await db.insert(workspaces).values({ slug: `ce-${randomUUID().slice(0, 8)}`, name: "Acme" }).returning()) as [Workspace];
  });

  it("sends the same failure once, and another reason again", async () => {
    connectFailed("slack", "exchange_failed", { workspaceId: ws.id, err: new Error("slack_oauth_failed: bad_client_secret") });
    connectFailed("slack", "exchange_failed", { workspaceId: ws.id });
    connectFailed("slack", "access_denied", { workspaceId: ws.id });
    syncFailed("hubspot", "sync_failed", ws.id);
    await vi.waitFor(() => expect(mine()).toHaveLength(3));
    expect(mine()).toContainEqual({
      to: "ops@example.test", workspaceName: "Acme", slug: ws.slug,
      kind: "connect", tool: "slack", reason: "exchange_failed", detail: "slack_oauth_failed: bad_client_secret",
    });
  });

  it("stops at 10 a day for one workspace, and sends nothing without a workspace", async () => {
    for (let i = 0; i < 15; i++) connectFailed("slack", `made_up_${i}`, { workspaceId: ws.id });
    connectFailed("slack", "bad_state");
    await vi.waitFor(() => expect(mine()).toHaveLength(10));
    expect(send).toHaveBeenCalledTimes(10);
  });

  it("reports a sign-in nobody came back from once, and leaves the others", async () => {
    await started("jira", 45);
    await started("linear", 45);
    await recordAudit(ws.id, { action: "integration.connected", actor: { type: "system", label: "t" }, target: { type: "integration", label: "linear" } });
    await started("github", 5);

    await reportUnfinished();
    await vi.waitFor(async () => expect(await failures()).toHaveLength(1));
    expect((await failures())[0]).toMatchObject({ targetLabel: "jira", meta: { reason: "never_came_back" } });
    await vi.waitFor(() => expect(mine()).toMatchObject([{ tool: "jira", reason: "never_came_back" }]));

    await reportUnfinished();
    await new Promise(r => setTimeout(r, 200));
    expect(await failures()).toHaveLength(1);
  });
});
