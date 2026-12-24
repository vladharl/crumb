import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac, generateKeyPairSync, randomInt, randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { accounts, accountUsers, db, items, itemTickets, workspaces, type Workspace } from "@crumb/db";
import { signState } from "@/lib/integrations/state";

// Several workspaces on one GitHub installation, each limited to its own
// repositories. The real callback, webhook and settings actions against
// Postgres, with a fake GitHub that enforces a token's repository_ids the way
// GitHub does.

const session = vi.hoisted(() => ({ ws: "", user: "user-1", role: "admin", by: new (process.getBuiltinModule("node:async_hooks").AsyncLocalStorage)<string>() }));
vi.mock("@/lib/auth", () => ({ getSession: async () => ({ workspace: { id: session.by.getStore() ?? session.ws }, user: { id: "user-1", role: session.role } }) }));
vi.mock("@/lib/server", () => ({
  getActiveSession: async () => {
    const { db: d, workspaces: w } = await import("@crumb/db");
    const { eq: is } = await import("drizzle-orm");
    const [workspace] = await d.select().from(w).where(is(w.id, session.ws));
    return { workspace, user: { id: session.user, name: "Ada", role: session.role } };
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/audit-server", () => ({ auditAs: async () => {} }));
vi.mock("@/lib/email", async (orig) => ({ ...(await orig<object>()), sendIntegrationDisconnected: async () => {} }));

import { GET } from "@/app/api/integrations/github/callback/route";
import { POST } from "@/app/api/integrations/github/webhook/route";
import { createIssue, listInstallationRepos } from "@/lib/integrations/github";
import { githubAccess } from "@/lib/integrations/github-scope";
import { disconnectGithub } from "@/app/(app)/settings/integrations/actions";
import { listGithubRepos, saveGithubRepos } from "@/app/(app)/settings/integrations/github-repo-actions";
import { saveGithubIngest } from "@/app/(app)/settings/integrations/github-ingest-actions";

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const APP = "https://crumb.example.test";
const tag = randomUUID().slice(0, 8);
const created: string[] = [];

const SHOP = { id: 1, full_name: "acme/shop" };
const SITE = { id: 2, full_name: "acme/site" };
const PAY = { id: 3, full_name: "acme/payroll" };
let install = "";
let live = [SHOP, SITE, PAY];
let admin: number[] = []; // the repositories the GitHub user administers
let loginOwner = 77;     // who holds the login "ada" now
let userReads = true;     // the user's own listing includes the installation
const tokens = new Map<string, number[]>(); // token: what it reaches

const fakeGithub = vi.fn(async (input: unknown, init?: RequestInit) => {
  const url = new URL(String(input));
  const auth = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "") ?? "";
  if (url.pathname === "/login/oauth/access_token") return Response.json({ access_token: "ghu_user" });
  if (url.pathname === "/user/installations") return Response.json({ installations: userReads ? [{ id: Number(install) }] : [] });
  if (url.pathname === `/user/installations/${install}/repositories`) {
    return Response.json({ repositories: live.map(r => ({ ...r, permissions: { admin: admin.includes(r.id), pull: true } })) });
  }
  if (url.pathname === `/app/installations/${install}`) {
    const at = new Date().toISOString();
    return Response.json({ account: { login: "acme", type: "Organization" }, created_at: at, updated_at: at });
  }
  if (url.pathname.endsWith("/access_tokens")) {
    const ids = init?.body ? (JSON.parse(String(init.body)) as { repository_ids: number[] }).repository_ids : live.map(r => r.id);
    if (ids.some(id => !live.some(r => r.id === id))) return new Response("not accessible", { status: 422 });
    const token = `ghs_${randomUUID()}`;
    tokens.set(token, ids);
    return Response.json({ token, expires_at: "" }, { status: 201 });
  }
  if (url.pathname === "/user") return Response.json({ id: 77, login: "ada" });
  if (url.pathname === "/user/77") return Response.json({ id: 77, login: "ada" });
  const asked = url.pathname.match(/^\/repos\/(.+)\/collaborators\/ada\/permission$/)?.[1];
  if (asked) return Response.json({ permission: admin.includes(live.find(r => r.full_name === asked)!.id) ? "admin" : "read", user: { id: loginOwner } });
  const reach = live.filter(r => tokens.get(auth)?.includes(r.id));
  if (url.pathname === "/installation/repositories") return Response.json({ total_count: reach.length, repositories: reach });
  const repo = url.pathname.match(/^\/repos\/([^/]+\/[^/]+)\/issues$/)?.[1];
  if (repo && reach.some(r => r.full_name === repo)) return Response.json({ number: 5, node_id: "I_5", html_url: `https://github.com/${repo}/issues/5`, title: "t", state: "open" }, { status: 201 });
  return new Response("not found", { status: 404 });
});

async function workspace(over: Partial<typeof workspaces.$inferInsert> = {}): Promise<Workspace> {
  const [ws] = await db.insert(workspaces).values({ slug: `gh-share-${tag}-${created.length}`, name: "Share", ...over }).returning();
  created.push(ws!.id);
  return ws!;
}
const read = async (id: string) => (await db.select().from(workspaces).where(eq(workspaces.id, id)))[0]!;
const names = async (ws: Workspace) => (await listInstallationRepos(githubAccess(ws)!)).map(r => r.fullName);

async function connect(ws: Workspace): Promise<string> {
  session.ws = ws.id;
  const res = await session.by.run(ws.id, () => GET(new Request(`${APP}/api/integrations/github/callback?installation_id=${install}&setup_action=install&code=good&state=${signState("github", ws.id)}`)));
  return res.headers.get("location")!.replace(`${APP}/settings/integrations?github=`, "");
}
async function deliver(event: string, body: object) {
  const raw = JSON.stringify({ installation: { id: Number(install) }, ...body });
  return POST(new Request(`${APP}/api/integrations/github/webhook`, {
    method: "POST", body: raw,
    headers: { "x-github-event": event, "x-hub-signature-256": `sha256=${createHmac("sha256", "hook").update(raw).digest("hex")}` },
  }));
}

describe.skipIf(!reachable && !process.env.CI)("one GitHub installation, several workspaces", () => {
  let first: Workspace, second: Workspace;

  beforeAll(() => {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" },
    });
    for (const [k, v] of Object.entries({
      CRUMB_APP_URL: APP, CRUMB_OAUTH_STATE_SECRET: "s", GITHUB_APP_ID: "1", GITHUB_APP_PRIVATE_KEY: privateKey,
      GITHUB_WEBHOOK_SECRET: "hook", GITHUB_APP_CLIENT_ID: "Iv1.test", GITHUB_APP_CLIENT_SECRET: "secret",
    })) vi.stubEnv(k, v);
    vi.stubGlobal("fetch", fakeGithub);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    if (created.length) await db.delete(workspaces).where(inArray(workspaces.id, created));
  });
  beforeEach(async () => {
    install = String(randomInt(1e9, 2e9));
    live = [SHOP, SITE, PAY];
    admin = [1, 2, 3];
    userReads = true;
    session.role = "admin";
    session.user = "user-1";
    loginOwner = 77;
    first = await workspace({ githubAppInstallId: install, githubDefaultRepo: SHOP.full_name, fix: { repo: SHOP.full_name, dial: "ship" } });
    second = await workspace();
  });

  it("lets a second workspace join with nothing until its admin picks, and leaves the first alone", async () => {
    expect(await connect(second)).toBe("connected_pick");
    let ws = await read(second.id);
    expect(ws.githubRepos).toMatchObject({ picked: [], allowed: [{ id: 1 }, { id: 2 }, { id: 3 }] });
    expect(ws.fix).toBeNull(); // shipping without review stays with the first
    expect(await names(ws)).toEqual([]);
    await expect(createIssue(githubAccess(ws)!, SITE.full_name, { title: "t" })).rejects.toThrow("github_no_repos_picked");

    expect(await saveGithubRepos([2])).toEqual({ ok: true });
    ws = await read(second.id);
    expect(ws.githubDefaultRepo).toBe(SITE.full_name);
    expect(await names(ws)).toEqual([SITE.full_name]);
    // GitHub itself refuses the token elsewhere.
    await expect(createIssue(githubAccess(ws)!, SHOP.full_name, { title: "t" })).rejects.toThrow("github_issue_create_failed");
    expect((await createIssue(githubAccess(ws)!, SITE.full_name, { title: "t" })).number).toBe(5);

    const a = await read(first.id);
    expect(a).toMatchObject({ githubAppInstallId: install, githubRepos: null, githubDefaultRepo: SHOP.full_name });
    expect(await names(a)).toHaveLength(3);
  });

  it("offers a joiner only the repositories they administer on GitHub", async () => {
    admin = [];
    expect(await connect(second)).toBe("error_no_admin_repos"); // can read all three
    userReads = false;
    expect(await connect(second)).toBe("error_not_owner");
    expect((await read(second.id)).githubAppInstallId).toBeNull();

    userReads = true;
    admin = [2];
    expect(await connect(second)).toBe("connected"); // one choice: picked
    expect(await listGithubRepos()).toEqual({ ok: true, repos: [{ id: 2, name: SITE.full_name }] });
    // A made-up request can't widen it.
    await saveGithubRepos([2, 3]);
    expect((await read(second.id)).githubRepos?.picked).toEqual([{ id: 2, name: SITE.full_name }]);
    expect(await saveGithubRepos(null)).toMatchObject({ ok: false });
    // Nor can reconnecting, also once the first workspace has left.
    session.ws = first.id;
    await disconnectGithub();
    expect(await connect(second)).toBe("connected");
    expect((await read(second.id)).githubRepos?.allowed).toEqual([{ id: 2, name: SITE.full_name }]);
    session.role = "pm";
    expect(await saveGithubRepos([])).toEqual({ ok: false, error: "forbidden" });
  });

  it("adds repositories made since, only for the admin who signed in to GitHub", async () => {
    live = [SHOP, SITE];
    admin = [2];
    await connect(second);
    live = [SHOP, SITE, PAY];
    admin = [2, 3];
    session.user = "user-2"; // another Crumb admin, unknown on GitHub
    expect(await listGithubRepos()).toEqual({ ok: true, repos: [{ id: 2, name: SITE.full_name }] });
    session.user = "user-1";
    loginOwner = 78; // the login went to someone else
    expect(await listGithubRepos()).toMatchObject({ repos: [{ id: 2 }] });
    loginOwner = 77;
    expect(await listGithubRepos()).toEqual({ ok: true, repos: [{ id: 2, name: SITE.full_name }, { id: 3, name: PAY.full_name }] });
    expect(await saveGithubRepos([2, 3])).toEqual({ ok: true });
    const { githubRepos } = await read(second.id);
    expect(githubRepos).toMatchObject({ by: { "user-1": 77 }, picked: [{ id: 2 }, { id: 3 }] });
    expect(githubRepos?.allowed?.map(r => r.id)).toEqual([2, 3]); // never the shop, which they can only read
  });

  it("keeps what is picked when another admin of the workspace updates the list", async () => {
    admin = [2];
    await connect(second);
    admin = [3];
    expect(await connect(second)).toBe("connected");
    const ws = await read(second.id);
    expect(ws.githubRepos?.allowed?.map(r => r.id).sort()).toEqual([2, 3]);
    expect(ws.githubRepos?.picked.map(r => r.id)).toEqual([2]);
    expect(ws.githubDefaultRepo).toBe(SITE.full_name);
  });

  it("only one of two workspaces connecting at once comes in without a limit", async () => {
    const [x, y] = [await workspace(), await workspace()];
    await db.update(workspaces).set({ githubAppInstallId: null }).where(eq(workspaces.id, first.id));
    const results = await Promise.all([connect(x), connect(y)]);
    expect(results.filter(r => r === "connected")).toHaveLength(1);
    const rows = [await read(x.id), await read(y.id)];
    expect(rows.filter(w => w.githubAppInstallId && !w.githubRepos)).toHaveLength(1);
  });

  it("lets the first workspace narrow itself, and widen again", async () => {
    session.ws = first.id;
    await db.update(workspaces).set({ githubIngest: { repos: [SHOP.full_name, SITE.full_name] } }).where(eq(workspaces.id, first.id));
    await saveGithubRepos([2, 3]);
    let ws = await read(first.id);
    expect(ws.githubDefaultRepo).toBeNull(); // was the shop
    expect(ws.githubIngest?.repos).toEqual([SITE.full_name]);
    await saveGithubIngest({ repos: [SHOP.full_name, PAY.full_name], read: "both", label: "", writeBack: false });
    expect((await read(first.id)).githubIngest?.repos).toEqual([PAY.full_name]);
    expect(await connect(first)).toBe("connected"); // a reconnect keeps the picks
    expect((await read(first.id)).githubRepos?.picked).toHaveLength(2);
    session.ws = first.id;
    expect(await saveGithubRepos(null)).toEqual({ ok: true });
    ws = await read(first.id);
    expect(await names(ws)).toHaveLength(3);
  });

  it("keeps working when a picked repository is deleted", async () => {
    await connect(second);
    await saveGithubRepos([2, 3]);
    live = [SHOP, SITE];
    expect(await names(await read(second.id))).toEqual([SITE.full_name]);
  });

  it("tells a workspace only about its own repositories", async () => {
    await connect(second);
    await saveGithubRepos([2]);
    const link = async (ws: Workspace, repo: string) => {
      const [a] = await db.insert(accounts).values({ workspaceId: ws.id, name: "Co" }).returning();
      const [u] = await db.insert(accountUsers).values({ workspaceId: ws.id, accountId: a!.id, email: `${randomUUID()}@co.test`, name: "C", initials: "C" }).returning();
      const [it] = await db.insert(items).values({ workspaceId: ws.id, accountId: a!.id, submitterId: u!.id, seq: 1, shortId: `GS-${randomUUID().slice(0, 6)}`, title: "t", type: "bug" }).returning();
      const [t] = await db.insert(itemTickets).values({ workspaceId: ws.id, itemId: it!.id, provider: "github", ticketKey: `${repo}#9`, url: `https://github.com/${repo}/issues/9`, status: "open" }).returning();
      return async () => (await db.select().from(itemTickets).where(eq(itemTickets.id, t!.id)))[0]!;
    };
    const a = await link(first, SHOP.full_name);
    const b = await link(second, SHOP.full_name); // left over from before it was limited
    const closed = (r: typeof SHOP) => deliver("issues", { action: "closed", issue: { number: 9, html_url: `https://github.com/${r.full_name}/issues/9`, state: "closed" }, repository: r });
    expect((await closed(SHOP)).status).toBe(200);
    expect((await a()).status).toBe("closed");
    expect((await b()).status).toBe("open");
    await db.update(workspaces).set({ githubRepos: { picked: [{ id: 1, name: SHOP.full_name }], allowed: [] } }).where(eq(workspaces.id, second.id));
    await closed(SHOP);
    expect((await b()).status).toBe("closed");
  });

  it("disconnecting one leaves the other; uninstalling on GitHub disconnects both", async () => {
    await connect(second);
    await saveGithubRepos([2]);
    await disconnectGithub();
    expect(await read(second.id)).toMatchObject({ githubAppInstallId: null, githubRepos: null });
    expect(await names(await read(first.id))).toHaveLength(3);

    await connect(second);
    await deliver("installation", { action: "deleted" });
    for (const id of [first.id, second.id]) {
      expect(await read(id)).toMatchObject({ githubAppInstallId: null, githubRepos: null, integrationAlerts: { github: { reason: "revoked" } } });
    }
  });
});
