import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as githubCallback } from "@/app/api/integrations/github/callback/route";
import { GET as slackCallback } from "@/app/api/integrations/slack/callback/route";
import { redirectToSettings } from "@/lib/integrations/callback";
import { safeDetail } from "@/lib/integrations/connect-log";
import { signState } from "@/lib/integrations/state";

// Nobody watches a customer connect a tool, so a failure has to say by itself
// which tool, which workspace and why.

const { recordAudit, getSession } = vi.hoisted(() => ({ recordAudit: vi.fn(async () => {}), getSession: vi.fn() }));
vi.mock("@/lib/audit", () => ({ recordAudit }));
vi.mock("@/lib/auth", () => ({ getSession }));

const WS = "f20454c8-62f5-4325-9bf2-b65933d18b46";
const req = (tool: string, query: string) => new Request(`http://0.0.0.0:3000/api/integrations/${tool}/callback?${query}`);
const lines = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.map(c => JSON.parse(String(c[0]))).filter(l => l.scope === "crumb/connect");

describe("connection log", () => {
  const out = vi.spyOn(console, "error").mockImplementation(() => {});
  beforeAll(() => {
    vi.stubEnv("CRUMB_APP_URL", "https://crumb.example.test");
    vi.stubEnv("CRUMB_OAUTH_STATE_SECRET", "test-state-secret");
  });
  afterAll(() => { vi.unstubAllEnvs(); out.mockRestore(); });
  beforeEach(() => { recordAudit.mockClear(); out.mockClear(); getSession.mockReset(); });

  it("records a refusal on the tool's page, with the tool's own words", async () => {
    await slackCallback(req("slack", `error=access_denied&error_description=Not+allowed&state=${signState("slack", WS)}`));
    expect(lines(out)).toMatchObject([{ level: "warn", tool: "slack", reason: "access_denied", workspaceId: WS, detail: "Not allowed" }]);
    expect(recordAudit).toHaveBeenCalledWith(WS, expect.objectContaining({
      action: "integration.connect_failed", target: { type: "integration", label: "slack" },
      meta: { reason: "access_denied", detail: "Not allowed" },
    }));
  });

  it("records an install by someone who may not connect tools", async () => {
    getSession.mockResolvedValue({ workspace: { id: WS }, user: { id: "u", role: "viewer" } });
    await githubCallback(req("github", `installation_id=42&setup_action=install&state=${signState("github", WS)}`));
    expect(lines(out)).toMatchObject([{ tool: "github", reason: "forbidden", workspaceId: WS }]);
  });

  it("records an admin who came back signed out", async () => {
    getSession.mockResolvedValue(null);
    await slackCallback(req("slack", `code=c&state=${signState("slack", WS)}`));
    expect(lines(out)).toMatchObject([{ tool: "slack", reason: "signed_out", workspaceId: WS }]);
  });

  it("a made-up callback gets a log line and touches no workspace", async () => {
    await slackCallback(req("slack", `code=c&state=slack.${WS}.1.x.forged`));
    expect(lines(out)).toMatchObject([{ tool: "slack", reason: "bad_state" }]);
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it("records a finished connection, and what a failed exchange threw", () => {
    const r = req("jira", `code=c&state=${signState("jira", WS)}`);
    redirectToSettings(r, "jira", "connected");
    expect(recordAudit).toHaveBeenLastCalledWith(WS, expect.objectContaining({ action: "integration.connected", meta: { result: "connected" } }));
    redirectToSettings(r, "jira", "error_exchange_failed", new Error("jira_token_exchange_failed: 401 invalid_client"));
    expect(recordAudit).toHaveBeenLastCalledWith(WS, expect.objectContaining({
      meta: { reason: "exchange_failed", detail: "jira_token_exchange_failed: 401 invalid_client" },
    }));
  });

  it("keeps no token or code from what a provider sent back", () => {
    const detail = safeDetail(new Error('hubspot_token_exchange_failed: 400 {"code":"na1-3f0c-9b1d-44aa-8c1e-000000000000","message":"bad code"}'));
    expect(detail).toBe('hubspot_token_exchange_failed: 400 {"code":"[hidden]","message":"bad code"}');
  });
});
