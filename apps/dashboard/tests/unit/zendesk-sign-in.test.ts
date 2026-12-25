import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, integrationConnections, workspaces, type Workspace } from "@crumb/db";
import { open } from "@/lib/crypto-at-rest";
import { upsertConnection } from "@/lib/integrations/feedback/connections";
import { syncFeedbackSource } from "@/lib/integrations/feedback/sync";
import { exchangeZendeskCode, isZendeskAdmin, readZendeskState, zendeskAuthUrl, zendeskSignInReady } from "@/lib/integrations/feedback/zendesk-oauth";
import { verifyState } from "@/lib/integrations/state";
import { GET as callback } from "@/app/api/integrations/zendesk/callback/route";

// The session check has its own tests (oauth-callback.spec.ts).
const from = vi.hoisted(() => ({ workspaceId: "" }));
vi.mock("@/lib/integrations/callback", async (original) => ({
  ...(await original<typeof import("@/lib/integrations/callback")>()),
  verifyCallback: async () => ({ ok: true, workspaceId: from.workspaceId, userId: "u", data: "acme_7" }),
}));
vi.mock("@/lib/entitlements", async (original) => ({
  ...(await original<typeof import("@/lib/entitlements")>()), integrationsAllowed: () => true,
}));

// "Sign in with Zendesk": the address it opens, the tokens it keeps fresh, and
// what a sync does when Zendesk refuses them.

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const EMPTY_EXPORT = { tickets: [], users: [], end_time: 1_800_000_000, end_of_stream: true };

// Answers by path, and keeps every request.
function zendeskAnswers(answers: Record<string, () => Response>) {
  const calls: { url: URL; init: RequestInit }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(input);
    calls.push({ url, init });
    return answers[url.pathname]!();
  }));
  return calls;
}
const authOf = (init: RequestInit) => (init.headers as Record<string, string>).authorization;

let ws: Workspace;
beforeAll(async () => {
  process.env.ZENDESK_CLIENT_ID = "crumb-client";
  process.env.ZENDESK_CLIENT_SECRET = "crumb-secret";
  process.env.CRUMB_OAUTH_STATE_SECRET ??= "test-state";
  [ws] = await db.insert(workspaces).values({ slug: `zd-${randomUUID().slice(0, 8)}`, name: "Zendesk" }).returning() as [Workspace];
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  delete process.env.ZENDESK_CLIENT_ID;
  delete process.env.ZENDESK_CLIENT_SECRET;
  await db.delete(workspaces).where(eq(workspaces.id, ws.id));
});

const saved = async () => (await db.select().from(integrationConnections).where(eq(integrationConnections.workspaceId, ws.id)))[0]!;
const connect = (expiresInMs: number) => upsertConnection(ws.id, "zendesk", {
  accessToken: "old-access", refreshToken: "old-refresh", tokenExpiresAt: new Date(Date.now() + expiresInMs),
  config: { subdomain: "acme", oauth: true },
}, new Date().toISOString());

describe("signing in", () => {
  it("opens the customer's own Zendesk and carries the address and first sync back, signed", () => {
    expect(zendeskSignInReady()).toBe(true);
    const url = new URL(zendeskAuthUrl(ws.id, "acme-help", 30, "https://crumb.test/api/integrations/zendesk/callback"));
    expect(url.origin + url.pathname).toBe("https://acme-help.zendesk.com/oauth/authorizations/new");
    expect(url.searchParams.get("scope")).toBe("tickets:read users:read");
    const v = verifyState("zendesk", url.searchParams.get("state")!);
    expect(v).toMatchObject({ ok: true, workspaceId: ws.id });
    expect(readZendeskState(v.ok ? v.data : undefined)).toEqual({ sub: "acme-help", days: 30 });
    expect(verifyState("hubspot", url.searchParams.get("state")!).ok).toBe(false);
  });

  it("refuses an address or window it didn't offer", () => {
    for (const bad of [undefined, "", "acme", "acme_5", "evil.com_7", "_7"]) expect(readZendeskState(bad)).toBeNull();
  });

  it("asks for the longest tokens, and names the grant it uses", async () => {
    const calls = zendeskAnswers({ "/oauth/tokens": () => json(201, { access_token: "a", refresh_token: "r", expires_in: 172_800 }) });
    const t = await exchangeZendeskCode("acme", "the-code", "https://crumb.test/cb");
    expect(t).toMatchObject({ accessToken: "a", refreshToken: "r" });
    expect(t.expiresAt.getTime()).toBeGreaterThan(Date.now() + 47 * 3_600_000);
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({
      grant_type: "authorization_code", code: "the-code", redirect_uri: "https://crumb.test/cb",
      client_id: "crumb-client", expires_in: 172_800, refresh_token_expires_in: 7_776_000,
    });
  });

  it("knows an admin from an agent", async () => {
    zendeskAnswers({ "/api/v2/users/me.json": () => json(200, { user: { role: "agent" } }) });
    expect(await isZendeskAdmin("acme", "a")).toBe(false);
    zendeskAnswers({ "/api/v2/users/me.json": () => json(200, { user: { role: "admin" } }) });
    expect(await isZendeskAdmin("acme", "a")).toBe(true);
  });
});

describe("coming back from Zendesk", () => {
  const visit = async () => (await callback(new Request("https://crumb.test/api/integrations/zendesk/callback?code=c&state=s"))).headers.get("location");
  const answers = {
    "/oauth/tokens": () => json(201, { access_token: "signed-in", refresh_token: "r", expires_in: 172_800 }),
    "/api/v2/users/me.json": () => json(200, { user: { role: "admin" } }),
    "/api/v2/incremental/tickets.json": () => json(200, EMPTY_EXPORT),
  };

  it("saves nothing for a workspace without a connection while Zendesk isn't offered", async () => {
    from.workspaceId = ws.id;
    const calls = zendeskAnswers(answers);
    expect(await visit()).toContain("zendesk=error_not_offered");
    expect(calls).toHaveLength(0);
    expect(await saved()).toBeUndefined();
  });

  it("renews a connection that exists", async () => {
    await upsertConnection(ws.id, "zendesk", { accessToken: "tok", config: { subdomain: "acme", email: "a@acme.test" } }, new Date().toISOString());
    zendeskAnswers(answers);
    expect(await visit()).toContain("zendesk=connected");
    expect(open((await saved()).accessToken!)).toBe("signed-in");
    // The first sync runs after the redirect.
    await vi.waitFor(async () => expect((await saved()).lastSyncedAt).not.toBeNull());
    await vi.waitFor(async () => expect((await saved()).config).not.toHaveProperty("syncingSince"));
  });
});

describe("keeping the tokens fresh", () => {
  it("uses a token that lasts, without asking for a new one", async () => {
    await connect(24 * 3_600_000);
    const calls = zendeskAnswers({ "/api/v2/incremental/tickets.json": () => json(200, EMPTY_EXPORT) });
    expect((await syncFeedbackSource(ws, await saved())).ok).toBe(true);
    expect(calls.map(c => authOf(c.init))).toEqual(["Bearer old-access"]);
  });

  it("trades a token near its end once, saves the new pair and uses it", async () => {
    await connect(5 * 60_000);
    const calls = zendeskAnswers({
      "/oauth/tokens": () => json(201, { access_token: "new-access", refresh_token: "new-refresh", expires_in: 172_800 }),
      "/api/v2/incremental/tickets.json": () => json(200, EMPTY_EXPORT),
    });
    expect((await syncFeedbackSource(ws, await saved())).ok).toBe(true);
    expect(calls.map(c => c.url.pathname)).toEqual(["/oauth/tokens", "/api/v2/incremental/tickets.json"]);
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ grant_type: "refresh_token", refresh_token: "old-refresh" });
    expect(authOf(calls[1]!.init)).toBe("Bearer new-access");
    const row = await saved();
    expect([open(row.accessToken!), open(row.refreshToken!)]).toEqual(["new-access", "new-refresh"]);
  });

  it("asks for a new sign-in only when Zendesk refuses the grant itself", async () => {
    await connect(0);
    zendeskAnswers({ "/oauth/tokens": () => json(400, { error: "invalid_grant" }) });
    expect(await syncFeedbackSource(ws, await saved())).toMatchObject({ ok: false, error: "auth" });
    expect((await saved()).status).toBe("error");

    await connect(0);
    zendeskAnswers({ "/oauth/tokens": () => json(401, { error: "invalid_client" }) });
    expect(await syncFeedbackSource(ws, await saved())).toMatchObject({ ok: false, error: "transient" });
    expect(await saved()).toMatchObject({ status: "active" });
    expect(open((await saved()).refreshToken!)).toBe("old-refresh");
  });

  it("leaves a connection that uses an API token as it is", async () => {
    await upsertConnection(ws.id, "zendesk", { accessToken: "tok", config: { subdomain: "acme", email: "a@acme.test" } }, new Date().toISOString());
    const calls = zendeskAnswers({ "/api/v2/incremental/tickets.json": () => json(200, EMPTY_EXPORT) });
    expect((await syncFeedbackSource(ws, await saved())).ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(authOf(calls[0]!.init)).toMatch(/^Basic /);
  });
});
