import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { db, oauthClients, workspaces, workspaceUsers, type WorkspaceUser } from "@crumb/db";
import { parseRegistration, redirectPlace, sharedRedirectUri, sharedScopes } from "@/lib/oauth-core";
import { disconnect, issueCode, findClient, listGrants, redeemCode, redeemRefresh } from "@/lib/oauth";
import { TOOL_ANNOTATIONS } from "@/lib/mcp/annotations";
import { TOOLS, toolScope } from "@/lib/mcp/tools";
import { POST as token } from "@/app/oauth/token/route";
import { POST as register } from "@/app/oauth/register/route";
import { POST as mcp } from "@/app/api/mcp/route";
import { GET as resource } from "@/app/.well-known/oauth-protected-resource/route";
import { GET as authServer } from "@/app/.well-known/oauth-authorization-server/route";

// How Claude and ChatGPT sign a person in: find the sign-in, register, get a
// code, trade it for a token, call a tool. The database part needs Postgres.

const CLAUDE = "https://claude.ai/api/mcp/auth_callback";
const CHATGPT = "https://chatgpt.com/connector/oauth/x";

describe("who may register itself", () => {
  it("accepts the AI apps and programs on this computer", () => {
    for (const u of [CLAUDE, "https://claude.com/api/mcp/auth_callback", "https://chatgpt.com/connector/oauth/abc", "http://localhost:3118/callback", "http://127.0.0.1:9/callback"]) {
      expect(sharedRedirectUri(u), u).toBe(true);
    }
  });
  it("refuses everyone else, look-alikes included", () => {
    for (const u of ["https://evil.com/cb", "https://claude.ai.evil.com/cb", "https://claude.ai@evil.com/cb", "https://x:y@claude.ai/cb", "https://claude.ai:8443/cb", "http://claude.ai/cb", "https://claude.ai/cb#x", "javascript:alert(1)", "nope"]) {
      expect(sharedRedirectUri(u), u).toBe(false);
    }
    expect(parseRegistration({ redirect_uris: [CLAUDE, "https://evil.com/cb"] })).toMatchObject({ ok: false, error: "invalid_redirect_uri" });
    expect(parseRegistration(null)).toMatchObject({ ok: false });
  });
  it("cleans the name, and never grants admin", () => {
    expect(parseRegistration({ redirect_uris: [CLAUDE], client_name: "<b>Claude</b>" })).toMatchObject({ ok: true, name: "bClaudeb" });
    // Who may write may also change settings, as far as their role goes. Not ChatGPT yet.
    expect(sharedScopes("read write admin", CLAUDE)).toEqual(["read", "write", "settings"]);
    expect(sharedScopes("read write settings", CHATGPT)).toEqual(["read", "write"]);
    for (const s of ["admin", "read", "bogus", "settings", "read settings"]) expect(sharedScopes(s, CLAUDE), s).toEqual(["read"]);
    expect(redirectPlace(CLAUDE)).toBe("claude.ai");
    expect(redirectPlace("http://localhost:1/cb")).toBe("an app on this computer");
  });
});

describe("an app that names no scope", () => {
  it("gets read and write, never admin", () => {
    for (const none of [undefined, null, "", " "]) {
      expect(sharedScopes(none, CHATGPT)).toEqual(["read", "write"]);
      expect(sharedScopes(none, CLAUDE)).toEqual(["read", "write", "settings"]);
    }
  });
});

describe("tool labels", () => {
  it("gives every tool a title and hints that match its scope", () => {
    for (const t of TOOLS) {
      const a = TOOL_ANNOTATIONS[t.name];
      expect(a?.title, t.name).toBeTruthy();
      // Two tools only read, and need the settings scope for what they show.
      const reads = toolScope(t.name) === "read" || ["read_security_log", "find_person_data"].includes(t.name);
      expect(a!.readOnlyHint, t.name).toBe(reads);
      // Every setting change asks the person first, unless they allow it for good in their assistant.
      if (!reads && toolScope(t.name) === "settings") expect(a!.destructiveHint, t.name).toBe(true);
    }
    expect(Object.keys(TOOL_ANNOTATIONS).sort()).toEqual(TOOLS.map(t => t.name).sort());
  });
});

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("signing in", () => {
  const tag = randomUUID().slice(0, 8);
  const verifier = "v".repeat(50);
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const wsIds: string[] = [];
  const clientIds: string[] = [];
  let ada: WorkspaceUser, bob: WorkspaceUser;

  const post = (body: unknown) => register(new Request("http://localhost/oauth/register", { method: "POST", body: JSON.stringify(body) }));
  const rpc = async (token: string | null, method: string, params?: unknown) => mcp(new Request("http://localhost/api/mcp", {
    method: "POST", headers: token ? { authorization: `Bearer ${token}` } : {}, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }));
  const signIn = async (user: WorkspaceUser) => {
    const reg = await (await post({ redirect_uris: [CLAUDE], client_name: "Claude" })).json();
    clientIds.push(reg.client_id);
    const client = (await findClient(reg.client_id))!;
    const code = await issueCode(client, user, ["read", "write"], CLAUDE, challenge);
    return { client, code };
  };

  beforeAll(async () => {
    for (const n of ["a", "b"]) {
      const [w] = await db.insert(workspaces).values({ slug: `signin-${n}-${tag}`, name: `Sign-in ${n}` }).returning();
      wsIds.push(w!.id);
      const [u] = await db.insert(workspaceUsers).values({ workspaceId: w!.id, email: `${n}-${tag}@crumb.test`, name: n, initials: "X", role: "admin" }).returning();
      if (n === "a") ada = u!; else bob = u!;
    }
  });
  afterAll(async () => {
    if (clientIds.length) await db.delete(oauthClients).where(inArray(oauthClients.clientId, clientIds));
    if (wsIds.length) await db.delete(workspaces).where(inArray(workspaces.id, wsIds));
  });

  it("points a client with no token at the sign-in", async () => {
    const res = await rpc(null, "tools/list");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toMatch(/^Bearer resource_metadata="http.*\/\.well-known\/oauth-protected-resource", scope="read write"$/);
    const doc = await resource(new Request("http://localhost/.well-known/oauth-protected-resource")).json();
    expect(doc.resource).toMatch(/\/api\/mcp$/);
    const as = await authServer(new Request("http://localhost/.well-known/oauth-authorization-server")).json();
    expect(as.issuer).toBe(doc.authorization_servers[0]);
    expect(as.registration_endpoint).toBe(`${as.issuer}/oauth/register`);
  });

  it("registers, signs in and calls a tool in the person's own workspace", async () => {
    const { client, code } = await signIn(ada);
    expect(client.workspaceId).toBeNull();
    const t = await redeemCode({ clientId: client.clientId, secret: null, code, redirectUri: CLAUDE, verifier });
    if (!t.ok) throw new Error(t.error);
    const tools = (await (await rpc(t.access_token, "tools/list")).json()).result.tools;
    expect(tools.find((x: { name: string }) => x.name === "list_items")).toMatchObject({ title: "List requests", annotations: { readOnlyHint: true } });
    const made = (await (await rpc(t.access_token, "tools/call", { name: "create_item", arguments: { account: "Acme", submitter_email: "pat@acme.test", type: "idea", title: "Dark mode" } })).json()).result;
    expect(made.isError).toBeUndefined();

    // The same app, approved by someone in another workspace, sees only theirs.
    const code2 = await issueCode(client, bob, ["read"], CLAUDE, challenge);
    const t2 = await redeemCode({ clientId: client.clientId, secret: null, code: code2, redirectUri: CLAUDE, verifier });
    if (!t2.ok) throw new Error(t2.error);
    const list = JSON.parse((await (await rpc(t2.access_token, "tools/call", { name: "list_items", arguments: {} })).json()).result.content[0].text);
    expect(list.count).toBe(0);

    // Each workspace lists its own person only, and can't disconnect the other's.
    expect((await listGrants(wsIds[0]!)).map(g => g.userId)).toEqual([ada.id]);
    await disconnect(wsIds[0]!, client.id, bob.id);
    expect((await rpc(t2.access_token, "ping")).status).toBe(200);
    await disconnect(wsIds[1]!, client.id, bob.id);
    expect((await rpc(t2.access_token, "ping")).status).toBe(401);
    expect((await rpc(t.access_token, "ping")).status).toBe(200);

    const signedIn = async () => (await listGrants(wsIds[0]!)).map(g => new Date(g.since).getTime()), since = await signedIn();
    const r = await redeemRefresh({ clientId: client.clientId, secret: null, refreshToken: t.refresh_token });
    // The list says when Ada signed in, however often the app renews its token.
    expect(await signedIn()).toEqual(since);
    expect(r.ok).toBe(true);
    // A refresh token works once.
    expect((await redeemRefresh({ clientId: client.clientId, secret: null, refreshToken: t.refresh_token })).ok).toBe(false);
  });

  it("gives a client secret to an app that asks for one", async () => {
    for (const m of ["client_secret_post", "client_secret_basic"]) {
      const reg = await (await post({ redirect_uris: [CLAUDE], client_name: "Claude", token_endpoint_auth_method: m })).json();
      clientIds.push(reg.client_id);
      expect(reg).toMatchObject({ token_endpoint_auth_method: m, client_secret: expect.stringMatching(/^crumb_cs_/), client_secret_expires_at: 0 });
      const client = (await findClient(reg.client_id))!;
      const redeem = async (secret: string) => {
        const code = await issueCode(client, ada, ["read"], CLAUDE, challenge);
        const form = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: CLAUDE, code_verifier: verifier });
        const headers: Record<string, string> = {};
        if (m === "client_secret_basic") headers.authorization = `Basic ${Buffer.from(`${reg.client_id}:${secret}`).toString("base64")}`;
        else { form.set("client_id", reg.client_id); form.set("client_secret", secret); }
        return token(new Request("http://localhost/oauth/token", { method: "POST", headers, body: form.toString() }));
      };
      expect((await redeem("crumb_cs_wrong")).status).toBe(401);
      const ok = await redeem(reg.client_secret);
      expect(ok.status).toBe(200);
      const { refresh_token } = await ok.json();
      expect((await redeemRefresh({ clientId: reg.client_id, secret: reg.client_secret, refreshToken: refresh_token })).ok).toBe(true);
    }
    // No method, or one Crumb doesn't have: a public client, and the answer says so.
    for (const m of [undefined, "none", "private_key_jwt"]) {
      const reg = await (await post({ redirect_uris: [CLAUDE], token_endpoint_auth_method: m })).json();
      clientIds.push(reg.client_id);
      expect(reg.token_endpoint_auth_method).toBe("none");
      expect(reg.client_secret).toBeUndefined();
    }
  });

  it("refuses a code without the right verifier, and a code issued without PKCE", async () => {
    const { client, code } = await signIn(ada);
    expect((await redeemCode({ clientId: client.clientId, secret: null, code, redirectUri: CLAUDE, verifier: "w".repeat(50) })).ok).toBe(false);
    const bare = await issueCode(client, ada, ["read"], CLAUDE, null);
    expect((await redeemCode({ clientId: client.clientId, secret: "guess", code: bare, redirectUri: CLAUDE, verifier: null })).ok).toBe(false);
  });

  it("stops at refresh when the teammate is deactivated", async () => {
    const { client, code } = await signIn(bob);
    const t = await redeemCode({ clientId: client.clientId, secret: null, code, redirectUri: CLAUDE, verifier });
    if (!t.ok) throw new Error(t.error);
    await db.update(workspaceUsers).set({ deactivatedAt: new Date() }).where(eq(workspaceUsers.id, bob.id));
    expect((await redeemRefresh({ clientId: client.clientId, secret: null, refreshToken: t.refresh_token })).ok).toBe(false);
  });
});
