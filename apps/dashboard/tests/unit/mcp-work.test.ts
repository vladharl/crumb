import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";

// Tickets, deals and code fixes over MCP, end to end against Postgres. GitHub
// and the start of a fix are answered here. What matters most: no second
// ticket by accident, and a yes to a fix is for the change that was shown.

const h = vi.hoisted(() => ({ n: 0, issues: [] as Array<{ repo: string; title: string }>, started: [] as string[], published: 0, down: false }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/webhooks", async (orig) => ({ ...(await orig<object>()), emitEvent: async () => {} }));
vi.mock("@/lib/entitlements", async (orig) => ({ ...(await orig<object>()), hasFeature: () => true, integrationsAllowed: () => true }));
vi.mock("@/lib/integrations/github", async (orig) => ({
  ...(await orig<object>()),
  listInstallationRepos: async () => { if (h.down) throw new Error("down"); return [{ id: 1, fullName: "acme/app" }, { id: 2, fullName: "acme/site" }]; },
  createIssue: async (_a: unknown, repo: string, i: { title: string }) => {
    h.issues.push({ repo, title: i.title });
    const n = ++h.n;
    return { number: n, nodeId: `I_${n}_${tag}`, url: `https://github.com/${repo}/issues/${n}`, title: i.title, state: "open" };
  },
  fetchIssue: async (_a: unknown, repo: string, n: number) => (n === 404 ? null : { number: n, nodeId: `I_${n}_${tag}`, url: `https://github.com/${repo}/issues/${n}`, title: "Old", state: "closed" }),
}));
vi.mock("@/lib/fix/run", async (orig) => ({
  ...(await orig<object>()),
  fixAvailable: (w: { githubAppInstallId: string | null }) => !!w.githubAppInstallId,
  startFix: async (_w: unknown, _u: unknown, shortId: string) => { if (h.started.includes(shortId)) return { ok: false, error: "fix_running" }; h.started.push(shortId); return { ok: true }; },
  publishFix: async () => { h.published++; return { ok: true }; },
}));

import { accountUsers, accounts, apiKeys, crmOpportunities, customRoles, db, fixRuns, flowDecisions, items, itemTickets, workspaces, workspaceUsers } from "@crumb/db";
import { newApiKey } from "@/lib/api-keys";
import { POST } from "@/app/api/mcp/route";

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const tag = randomUUID().slice(0, 8);
type Who = "admin" | "pm" | "noArr" | "viewer" | "other";
const keys = {} as Record<Who, string>;
const fb: Record<string, string> = {};
let ws = "";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(who: Who, name: string, args: Record<string, unknown> = {}): Promise<any> {
  const res = await (await POST(new Request("http://localhost/api/mcp", {
    method: "POST", headers: { authorization: `Bearer ${keys[who]}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }))).json();
  if (res.error) return { error: res.error.message };
  return res.result.isError ? { error: res.result.content[0].text as string } : JSON.parse(res.result.content[0].text);
}
const tickets = (id: string) => db.select().from(itemTickets).where(eq(itemTickets.itemId, fb[id]!));

describe.skipIf(!reachable && !process.env.CI)("tickets, deals and fixes over MCP (db)", () => {
  beforeAll(async () => {
    ws = (await db.insert(workspaces).values({ slug: `mcpw-${tag}`, name: "Work", githubAppInstallId: `8${Date.now()}`, githubDefaultRepo: "acme/app" }).returning({ id: workspaces.id }))[0]!.id;
    const far = (await db.insert(workspaces).values({ slug: `mcpx-${tag}`, name: "Other" }).returning({ id: workspaces.id }))[0]!.id;
    const [role] = await db.insert(customRoles).values({ workspaceId: ws, name: "No revenue", baseRole: "pm", deny: ["arr.view"] }).returning({ id: customRoles.id });
    for (const [who, base, workspaceId, customRoleId] of [["admin", "admin", ws, null], ["pm", "pm", ws, null], ["noArr", "pm", ws, role!.id], ["viewer", "viewer", ws, null], ["other", "admin", far, null]] as const) {
      const [u] = await db.insert(workspaceUsers).values({ workspaceId, email: `${who}-${tag}@crumb.test`, name: who, initials: "U", role: base, customRoleId } as typeof workspaceUsers.$inferInsert).returning({ id: workspaceUsers.id });
      const k = newApiKey(); keys[who] = k.raw;
      await db.insert(apiKeys).values({ workspaceId, createdByWorkspaceUserId: u!.id, name: who, tokenHash: k.hash, prefix: k.prefix });
    }
    const [acme, zed] = await db.insert(accounts).values(["Acme", "Zed"].map(name => ({ workspaceId: ws, name, arrCents: 5_000_000, arrSource: "manual" }))).returning({ id: accounts.id });
    const [kim] = await db.insert(accountUsers).values({ workspaceId: ws, accountId: acme!.id, email: `kim-${tag}@acme.test`, name: "Kim", initials: "K" }).returning({ id: accountUsers.id });
    for (let seq = 1; seq <= 3; seq++) {
      const [i] = await db.insert(items).values({ workspaceId: ws, seq, shortId: `FB-${seq}`, title: `Bug ${seq}`, body: "Broken", type: "bug", status: "open", accountId: acme!.id, submitterId: kim!.id, source: "widget", lane: seq === 3 ? null : "fix" } as typeof items.$inferInsert).returning({ id: items.id });
      fb[`FB-${seq}`] = i!.id;
    }
    await db.insert(crmOpportunities).values([["1", "Acme expansion", acme!.id], ["2", "Twin", acme!.id], ["3", "Twin", acme!.id], ["4", "Zed new", zed!.id]].map(([externalId, name, accountId]) =>
      ({ workspaceId: ws, accountId: accountId!, provider: "salesforce", externalId: externalId!, name: name!, stage: "Proposal", amountCents: 1_200_000 })));
    await db.insert(flowDecisions).values({ workspaceId: ws, itemId: fb["FB-1"]!, ruleName: "Small bugs", type: "bug", wanted: "fix", lane: "fix" });
    await db.insert(fixRuns).values({ workspaceId: ws, itemId: fb["FB-1"]!, repo: "acme/app", status: "held", summary: "It adds one.", diff: "- a\n+ b", testDiff: "+ t", changedLines: 2 });
  });
  afterAll(async () => {
    await db.delete(items).where(eq(items.workspaceId, ws));
    await db.delete(workspaces).where(sql`slug in (${`mcpw-${tag}`}, ${`mcpx-${tag}`})`);
  });

  it("says where tickets can go", async () => {
    expect(await call("pm", "list_ticket_targets")).toEqual({ connected: ["github"] });
    expect(await call("other", "list_ticket_targets")).toMatchObject({ connected: [], connect: expect.stringContaining("/settings/integrations") });
    expect(await call("pm", "list_ticket_targets", { tool: "github" })).toMatchObject({ called: "Repository", default: "acme/app", targets: [{ id: "acme/app" }, { id: "acme/site" }] });
    expect((await call("pm", "list_ticket_targets", { tool: "linear" })).error).toBe("Linear isn't connected on this workspace.");
    h.down = true;
    expect((await call("pm", "list_ticket_targets", { tool: "github" })).error).toBe("Couldn't load targets from GitHub.");
    h.down = false;
  });

  it("creates one ticket, and a second only when asked", async () => {
    const args = { short_id: "FB-1", tool: "github", title: "Fix the list", body: "Steps" };
    expect((await call("viewer", "create_ticket", args)).error).toMatch(/role/);
    expect((await call("other", "create_ticket", args)).error).toMatch(/FB-1/);
    expect((await call("pm", "create_ticket", { ...args, target: "acme/nope" })).error).toMatch(/no repository "acme\/nope".*acme\/app, acme\/site/);
    expect((await call("pm", "create_ticket", { ...args, tool: "jira" })).error).toMatch(/Jira isn't connected/);
    expect(h.issues).toHaveLength(0);

    expect(await call("pm", "create_ticket", args)).toMatchObject({ ok: true, ticket: "acme/app#1", url: "https://github.com/acme/app/issues/1" });
    expect((await call("pm", "create_ticket", args)).error).toMatch(/has acme\/app#1 in GitHub already/);
    expect(h.issues).toHaveLength(1);
    expect(await call("pm", "create_ticket", { ...args, target: "acme/site", another: true })).toMatchObject({ ticket: "acme/site#2" });
    expect(await tickets("FB-1")).toHaveLength(2);
  });

  it("links and unlinks a ticket that exists", async () => {
    const url = "https://github.com/acme/app/issues/77";
    expect(await call("pm", "link_ticket", { short_id: "FB-2", ticket: url })).toMatchObject({ ticket: "acme/app#77" });
    expect((await call("pm", "link_ticket", { short_id: "FB-2", ticket: url })).error).toMatch(/already linked/);
    expect((await call("pm", "link_ticket", { short_id: "FB-2", ticket: "https://github.com/acme/app/issues/404" })).error).toBeTruthy();
    expect((await call("viewer", "link_ticket", { short_id: "FB-2", ticket: url, unlink: true })).error).toMatch(/role/);
    expect((await call("pm", "link_ticket", { short_id: "FB-2", ticket: "acme/app#1", unlink: true })).error).toMatch(/Its tickets: acme\/app#77/);
    expect(await call("pm", "link_ticket", { short_id: "FB-2", ticket: "ACME/app#77", unlink: true })).toMatchObject({ unlinked: "acme/app#77" });
    expect(await tickets("FB-2")).toHaveLength(0);
  });

  it("lets only an admin change where tickets go", async () => {
    const repo = async () => (await db.select().from(workspaces).where(eq(workspaces.id, ws)))[0]!.githubDefaultRepo;
    expect((await call("pm", "set_ticket_default", { tool: "github", target: "acme/site" })).error).toMatch(/admins/);
    expect((await call("admin", "set_ticket_default", { tool: "github", target: "evil/repo" })).error).toMatch(/no repository/);
    expect(await repo()).toBe("acme/app");
    await call("admin", "set_ticket_default", { tool: "github", target: "acme/site" });
    expect(await repo()).toBe("acme/site");
  });

  it("links a deal of a customer who asks, and hides amounts without the right", async () => {
    const before = await call("pm", "list_deals", { short_id: "FB-1" });
    expect(before.linked).toEqual([]);
    expect(before.others.map((d: { name: string }) => d.name).sort()).toEqual(["Acme expansion", "Twin", "Twin"]);
    expect((await call("pm", "link_deal", { short_id: "FB-1", deal: "Twin" })).error).toMatch(/2 deals are called/);
    expect((await call("pm", "link_deal", { short_id: "FB-1", deal: "Zed new" })).error).toMatch(/No such deal/);
    expect((await call("viewer", "link_deal", { short_id: "FB-1", deal: "Acme expansion" })).error).toMatch(/role/);
    expect(await call("pm", "link_deal", { short_id: "FB-1", deal: "acme expansion" })).toMatchObject({ linked: "Acme expansion" });
    expect(await call("pm", "list_deals", { short_id: "FB-1" })).toMatchObject({ open_usd: 12_000, linked: [{ name: "Acme expansion", amount_usd: 12_000 }] });

    const hidden = await call("noArr", "list_deals", { short_id: "FB-1" });
    expect(hidden).toMatchObject({ open_usd: null, linked: [{ name: "Acme expansion", amount_usd: null }] });
    expect(JSON.stringify(hidden)).not.toMatch(/12000|1200000|50000/);

    expect(await call("pm", "link_deal", { short_id: "FB-1", deal: before.others.find((d: { name: string }) => d.name === "Acme expansion").deal_id, unlink: true })).toMatchObject({ unlinked: "Acme expansion" });
    expect((await call("pm", "link_deal", { short_id: "FB-1", deal: "Acme expansion", unlink: true })).error).toMatch(/isn't linked/);
  });

  it("shows a held fix, and takes a yes only for what it showed", async () => {
    expect((await call("viewer", "get_fix", { short_id: "FB-1" })).error).toMatch(/role/);
    const got = await call("admin", "get_fix", { short_id: "FB-1" });
    expect(got).toMatchObject({ fix: { state: "held", change: "- a\n+ b", test: "+ t", open_to_approve: expect.stringContaining("/thread/FB-1") }, handled_by: { who: "auto_fix", rule: "Small bugs" } });
    expect((await call("admin", "turn_down_fix", { short_id: "FB-1", yes: true })).error).toMatch(/yes/);
    const code = got.fix.code;
    expect((await call("pm", "approve_fix", { short_id: "FB-1", code: "yes" })).error).toMatch(/Nothing happened/);
    await db.update(fixRuns).set({ diff: "- a\n+ evil" }).where(eq(fixRuns.itemId, fb["FB-1"]!));
    expect((await call("admin", "approve_fix", { short_id: "FB-1", code })).error).toMatch(/something changed/);
    await db.update(fixRuns).set({ diff: "- a\n+ b" }).where(eq(fixRuns.itemId, fb["FB-1"]!));
    expect((await call("viewer", "approve_fix", { short_id: "FB-1", code })).error).toMatch(/role/);
    expect(h.published).toBe(0);
    expect(await call("admin", "approve_fix", { short_id: "FB-1", code })).toMatchObject({ approved: true });
    expect(h.published).toBe(1);

    expect(await call("pm", "turn_down_fix", { short_id: "FB-1" })).toMatchObject({ turned_down: true });
    expect(await call("pm", "get_fix", { short_id: "FB-1" })).toMatchObject({ fix: { state: "turned_down" }, handled_by: { who: "teammate" } });
    expect((await call("pm", "turn_down_fix", { short_id: "FB-1" })).error).toMatch(/No fix waits/);
  });

  it("starts a fix and corrects who handles a request", async () => {
    expect((await call("viewer", "start_fix", { short_id: "FB-2" })).error).toMatch(/role/);
    expect(await call("pm", "start_fix", { short_id: "FB-2" })).toMatchObject({ started: true });
    expect((await call("pm", "start_fix", { short_id: "FB-2" })).error).toMatch(/already running/);

    expect(await call("pm", "route_request", { short_id: "FB-2", to: "product_team" })).toMatchObject({ changed: true });
    expect((await db.select().from(items).where(and(eq(items.workspaceId, ws), eq(items.shortId, "FB-2"))))[0]!.lane).toBe("product");
    expect(await call("pm", "route_request", { short_id: "FB-2", to: "product_team" })).toMatchObject({ changed: false });
    expect((await call("pm", "route_request", { short_id: "FB-3", to: "auto_fix" })).error).toMatch(/hasn't sorted FB-3/);
    expect((await call("viewer", "route_request", { short_id: "FB-2", to: "teammate" })).error).toMatch(/role/);
    expect(h.started).toEqual(["FB-2"]);
  });
});
