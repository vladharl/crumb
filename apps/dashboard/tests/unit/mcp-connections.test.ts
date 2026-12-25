import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";

// Connections, webhooks and keys over MCP, end to end against Postgres, with
// the outside tools stood in for. What matters most: no secret goes out or
// comes in, and none can be pointed at a new address.

const h = vi.hoisted(() => ({ synced: [] as string[], sent: [] as string[] }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/entitlements", async (orig) => ({ ...(await orig<object>()), hasFeature: () => true, integrationsAllowed: () => true }));
vi.mock("@/lib/integrations/crm/sync", async (orig) => ({ ...(await orig<object>()), syncCrmAccounts: async (_w: unknown, p: string) => { h.synced.push(p); } }));
vi.mock("@/lib/integrations/crm", async (orig) => ({
  ...(await orig<object>()),
  getCrmAdapter: () => ({ configured: () => true, arrField: (w: { salesforceArrField: string | null }) => w.salesforceArrField, numberFields: async () => [{ name: "AnnualRevenue", label: "Annual Revenue" }, { name: "ARR__c", label: "ARR" }] }),
}));
vi.mock("@/lib/integrations/crm/salesforce", async (orig) => ({ ...(await orig<object>()), sfClient: () => ({ get: async () => ({ fields: [{ name: "Region__c", label: "Region", type: "string" }, { name: "Renewal__c", label: "Renewal date", type: "date" }] }) }) }));
vi.mock("@/lib/integrations/linear", async (orig) => ({
  ...(await orig<object>()), liveToken: async () => "t", listTeams: async () => [{ id: "team-1", name: "Mobile", key: "MOB" }],
  listStates: async () => [{ id: "s1", name: "Backlog", type: "unstarted" }, { id: "s2", name: "Doing", type: "started" }, { id: "s3", name: "Done", type: "completed" }],
}));
vi.mock("@/lib/integrations/jira", async (orig) => ({
  ...(await orig<object>()), jiraSites: async () => ({ accessToken: "t", sites: [{ id: "c1", name: "acme", url: "https://acme.atlassian.net" }, { id: "c2", name: "beta", url: "https://beta.atlassian.net" }] }), setUpSite: async () => {},
}));
vi.mock("@/lib/integrations/github", async (orig) => ({ ...(await orig<object>()), listInstallationRepos: async () => [{ id: 1, fullName: "acme/app" }, { id: 2, fullName: "acme/site" }] }));
vi.mock("@/lib/integrations/discord", async (orig) => ({ ...(await orig<object>()), listGuildChannels: async () => ({ forums: [{ id: "111111", name: "ideas" }], channels: [{ id: "222222", name: "general" }] }) }));
vi.mock("@/lib/integrations/analytics/sync", () => ({ syncConnection: async () => ({ ok: true }) }));
vi.mock("@/lib/integrations/servicenow", async (orig) => ({ ...(await orig<object>()), listCases: async (_c: unknown, q: string) => { if (q === "bad") throw new Error("x 400 y"); return []; } }));
vi.mock("@/lib/webhooks", async (orig) => ({ ...(await orig<object>()), sendTestEvent: async (e: { url: string }) => { h.sent.push(e.url); return { ok: false, status: 500, message: "It answered with an error" }; } }));

import { accounts, analyticsConnections, apiKeys, billingCustomers, cohorts, customFields, db, integrationConnections, oauthClients, oauthRefreshTokens, signals, signalSources, webhookEndpoints, workspaces, workspaceUsers } from "@crumb/db";
import { newApiKey } from "@/lib/api-keys";
import { POST } from "@/app/api/mcp/route";

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const tag = randomUUID().slice(0, 8);
type Who = "admin" | "writer" | "pm" | "viewer" | "other";
const keys = {} as Record<Who, string>;
const mail = (who: string) => `${who}-${tag}@crumb.test`;
let ws = "";

const rpc = async (who: Who, method: string, params: object = {}) => (await POST(new Request("http://localhost/api/mcp", {
  method: "POST", headers: { authorization: `Bearer ${keys[who]}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
}))).json();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(who: Who, name: string, args: Record<string, unknown> = {}): Promise<any> {
  const res = await rpc(who, "tools/call", { name, arguments: args });
  if (res.error) return { error: res.error.message };
  return res.result.isError ? { error: res.result.content[0].text as string } : JSON.parse(res.result.content[0].text);
}
const now = async () => (await db.select().from(workspaces).where(eq(workspaces.id, ws)))[0]!;
const tool = async (name: string) => (await call("viewer", "list_connections")).tools.find((t: { tool: string }) => t.tool === name);

describe.skipIf(!reachable && !process.env.CI)("connections over MCP (db)", () => {
  const users: Record<string, string> = {};
  beforeAll(async () => {
    ws = (await db.insert(workspaces).values({
      slug: `mcpc-${tag}`, name: "Connections", salesforceAccessToken: "SECRET", salesforceInstanceUrl: "https://acme.my.salesforce.com", linearAccessToken: "SECRET", jiraAccessToken: "SECRET", githubAppInstallId: `9${Date.now()}`, githubAppInstallAccount: "acme",
      discord: { guildId: "333333", guildName: "Acme fans" }, billingStripeKey: "SECRET", trackers: { servicenow: { instance: "acme", user: "u", password: "SECRET", table: "incident" } },
    } as typeof workspaces.$inferInsert).returning({ id: workspaces.id }))[0]!.id;
    const far = (await db.insert(workspaces).values({ slug: `mcpd-${tag}`, name: "Other" }).returning({ id: workspaces.id }))[0]!.id;
    const all = ["read", "write", "settings"];
    for (const [who, role, workspaceId, scopes] of [["admin", "admin", ws, all], ["pm", "pm", ws, all], ["viewer", "viewer", ws, all], ["other", "admin", far, all], ["writer", "admin", ws, ["read", "write"]]] as const) {
      const as = who === "writer" ? "admin" : who;
      users[as] ??= (await db.insert(workspaceUsers).values({ workspaceId, email: mail(as), name: as, initials: "U", role }).returning({ id: workspaceUsers.id }))[0]!.id;
      const k = newApiKey(); keys[who] = k.raw;
      await db.insert(apiKeys).values({ workspaceId, createdByWorkspaceUserId: users[as]!, name: who, tokenHash: k.hash, prefix: k.prefix, scopes: [...scopes] });
    }
    await db.insert(webhookEndpoints).values([{ workspaceId: ws, url: "https://hooks.acme.test/a", secret: "SECRET", events: ["item.created"] }, { workspaceId: far, url: "https://hooks.far.test/a", secret: "SECRET" }]);
    await db.insert(signalSources).values([{ workspaceId: ws, kind: "discourse", name: "Forum", config: { baseUrl: "https://forum.acme.test" }, secret: "SECRET" }, { workspaceId: ws, kind: "x", name: "X", config: { query: "acme" }, secret: "SECRET" }]);
    await db.insert(integrationConnections).values({ workspaceId: ws, provider: "gong", accessToken: "SECRET", status: "error", error: "auth" });
    await db.insert(accounts).values({ workspaceId: ws, name: "Acme" });
    await db.insert(billingCustomers).values(["Acme Inc", "Birch", "Test"].map((name, i) => ({ workspaceId: ws, provider: "stripe", externalId: `cus_${i}`, name, arrCents: 120000 })));
    const [a] = await db.insert(analyticsConnections).values({ workspaceId: ws, provider: "posthog", secret: "SECRET" }).returning();
    await db.insert(cohorts).values(["Power users", "Churned"].map((name, i) => ({ workspaceId: ws, connectionId: a!.id, externalId: String(i), name, size: 10 })));
    await db.insert(customFields).values({ workspaceId: ws, entity: "account", label: "Region", type: "text" } as typeof customFields.$inferInsert);
  });
  afterAll(async () => {
    await db.delete(signals).where(eq(signals.workspaceId, ws));
    await db.delete(workspaces).where(sql`slug in (${`mcpc-${tag}`}, ${`mcpd-${tag}`})`);
    await db.delete(oauthClients).where(eq(oauthClients.clientId, `shared-${tag}`));
  });

  it("shows what is connected, and never a secret", async () => {
    const r = await call("admin", "list_connections");
    expect(r.tools.find((t: { tool: string }) => t.tool === "salesforce")).toMatchObject({ connected: true, as: "https://acme.my.salesforce.com" });
    expect(r.tools.find((t: { tool: string }) => t.tool === "gong")).toMatchObject({ connected: true, problem: expect.stringContaining("refused") });
    expect(r.tools.find((t: { tool: string }) => t.tool === "jira").problem).toMatch(/set_ticket_sync/);
    // Not offered until Zendesk approves it.
    expect(r.tools.map((t: { tool: string }) => t.tool)).not.toContain("zendesk");
    expect(r.webhooks).toEqual([expect.objectContaining({ url: "https://hooks.acme.test/a", on: true })]);
    expect((await call("viewer", "list_connections")).webhooks).toBeNull();
    const all = [r, await call("admin", "list_access")];
    for (const t of ["salesforce", "linear", "github", "discord", "servicenow", "stripe", "posthog", "gong", "jira"]) { const one = await call("admin", "get_connection", { tool: t }); expect(one.error, t).toBeUndefined(); all.push(one); }
    expect(JSON.stringify(all)).not.toContain("SECRET");
    expect((await call("pm", "get_connection", { tool: "github" })).error).toMatch(/Only workspace admins/);
    expect((await call("admin", "get_connection", { tool: "slack" })).error).toMatch(/isn't connected/);
    expect((await call("other", "list_connections")).tools.filter((t: { connected: boolean }) => t.connected)).toEqual([]);
  });

  it("changes connections only for an admin", async () => {
    for (const [name, args] of [["disconnect_tool", { tool: "github" }], ["set_crm_revenue_field", { tool: "salesforce", field: "ARR" }], ["set_salesforce_sync", { write_back: false }], ["set_ticket_sync", { move_tickets: true }], ["set_github", { write_back: true }], ["set_discord", { emoji: "x" }], ["set_servicenow_cases", { on: true }], ["set_cohorts", { tool: "posthog", turn_on: ["Churned"] }], ["set_session_recording", { on: true }], ["save_review_source", { source: "X", name: "Y" }], ["remove_review_source", { source: "X" }], ["update_webhook", { webhook: "x", on: false }], ["delete_webhook", { webhook: "x" }], ["send_test", { teams: true }], ["revoke_access", { api_key: "admin" }]] as const) {
      expect((await call("pm", name, args)).error, name).toMatch(/Only workspace admins/);
      expect((await call("writer", name, args)).error, name).toMatch(/Connect Crumb again/);
    }
    expect((await call("other", "delete_webhook", { webhook: "https://hooks.acme.test/a" })).error).toMatch(/No webhook/);
  });

  it("sets the CRM fields from what Salesforce has", async () => {
    expect((await call("admin", "set_crm_revenue_field", { tool: "salesforce", field: "Nope" })).error).toMatch(/There are: /);
    expect(await call("admin", "set_crm_revenue_field", { tool: "salesforce", field: "arr__c" })).toMatchObject({ revenue_field: "ARR__c" });
    expect((await now()).salesforceArrField).toBe("ARR__c");
    expect(await call("admin", "set_salesforce_sync", { renewal_field: "Renewal date", crumb_field: "region", salesforce_field: "Region__c", write_back: false }))
      .toMatchObject({ write_back: false, renewal_field: "Renewal__c", field_map: [{ crumb_field: "Region", salesforce_field: "Region__c" }] });
    expect(await call("admin", "set_salesforce_sync", { crumb_field: "Region", salesforce_field: "none" })).toMatchObject({ write_back: false, renewal_field: "Renewal__c", field_map: [{ salesforce_field: null }] });
    expect((await call("admin", "set_salesforce_sync", { contact_language_field: "Nope" })).error).toMatch(/No Salesforce field/);
  });

  it("maps ticket statuses without losing the rest", async () => {
    expect((await call("admin", "set_ticket_sync", { planned: "Backlog" })).error).toMatch(/tool and target/);
    expect(await call("admin", "set_ticket_sync", { tool: "linear", target: "MOB", use_suggested: true, review: "Backlog", move_tickets: true, evidence: ["count"] }))
      .toMatchObject({ move_tickets: true, evidence: ["count"], statuses: { review: "Backlog", planned: "Backlog", progress: "Doing", shipped: "Done", declined: null } });
    expect(await call("admin", "set_ticket_sync", { tool: "linear", target: "Mobile", planned: "none" })).toMatchObject({ statuses: { review: "Backlog", planned: null, progress: "Doing" }, move_tickets: true });
    expect(await call("admin", "set_ticket_sync", { evidence: [] })).toMatchObject({ evidence: [], move_tickets: true });
    expect((await call("admin", "set_ticket_sync", { evidence: ["salaries"] })).error).toMatch(/evidence/);
    expect((await now()).ticketSync!.linear!["team-1"]).toEqual({ review: "s1", progress: "s2", shipped: "s3" });
    expect(await call("admin", "set_ticket_sync", { jira_site: "https://beta.atlassian.net/" })).toMatchObject({ jira_site: "https://beta.atlassian.net" });
    expect((await call("admin", "set_ticket_sync", { jira_site: "evil" })).error).toMatch(/There are: acme, beta/);
  });

  it("chooses what GitHub, Discord, ServiceNow and PostHog bring in", async () => {
    expect((await call("admin", "set_github", { read_from: ["evil/repo"] })).error).toMatch(/can't see/);
    // The second save builds on the first one.
    expect(await call("admin", "set_github", { repositories: ["acme/app"], read_from: ["acme/app"], read: "issues", only_with_label: "feedback", write_back: true })).toMatchObject({ repositories: ["acme/app"], read_from: ["acme/app"], read: "issues", only_with_label: "feedback", write_back: true });
    expect((await call("admin", "set_github", { read_from: ["acme/site"] })).error).toMatch(/doesn't use acme\/site/);
    expect(await call("admin", "set_github", { repositories: ["all"], only_with_label: "none" })).toMatchObject({ repositories: "all", read_from: ["acme/app"], read: "issues", only_with_label: null, write_back: true });

    expect(await call("admin", "set_discord", { forums: ["#ideas"], channels: ["general"] })).toMatchObject({ forums: ["ideas"], channels: ["general"], emoji: "💡" });
    expect(await call("admin", "set_discord", { emoji: "🔥" })).toMatchObject({ forums: ["ideas"], emoji: "🔥" });
    expect((await now()).discord!.cursors!["111111"]).toBeTruthy();

    expect((await call("admin", "set_servicenow_cases", { on: true, query: "bad" })).error).toMatch(/query/);
    expect(await call("admin", "set_servicenow_cases", { on: true, query: "category=feedback", days_back: 7 })).toMatchObject({ read_cases: true, case_query: "category=feedback" });
    expect(await call("admin", "set_servicenow_cases", { on: false })).toMatchObject({ read_cases: false, case_query: "category=feedback" });

    expect(await call("admin", "set_cohorts", { tool: "posthog", turn_on: ["power users"] })).toMatchObject({ on: [{ name: "Power users" }] });
    expect(await call("admin", "set_cohorts", { tool: "posthog", turn_on: ["Churned"], turn_off: ["Power users"] })).toMatchObject({ on: [{ name: "Churned" }] });
    expect(await call("admin", "set_session_recording", { on: true })).toMatchObject({ session_recording: true });
  });

  it("matches Stripe customers and starts a sync, for a PM too", async () => {
    const list = (await call("pm", "get_connection", { tool: "stripe" })).customers_without_a_match;
    expect(list.map((c: { name: string }) => c.name)).toEqual(["Acme Inc", "Birch", "Test"]);
    expect((await call("viewer", "match_stripe_customer", { stripe_customer: "Birch", ignore: true })).error).toMatch(/role/);
    expect((await call("pm", "match_stripe_customer", { stripe_customer: "Birch" })).error).toMatch(/one of/);
    expect(await call("pm", "match_stripe_customer", { stripe_customer: "Acme Inc", customer: "Acme" })).toMatchObject({ customer: "Acme", made: false });
    expect(await call("pm", "match_stripe_customer", { stripe_customer: "Birch", make_new: true })).toMatchObject({ customer: "Birch", made: true });
    expect(await call("pm", "match_stripe_customer", { stripe_customer: "Test", ignore: true })).toMatchObject({ ignored: "Test" });
    expect((await call("pm", "get_connection", { tool: "stripe" })).customers_without_a_match).toEqual([]);
    expect((await db.select().from(accounts).where(and(eq(accounts.workspaceId, ws), eq(accounts.name, "Acme"))))[0]!.arrCents).toBe(120000);
    h.synced.length = 0;
    expect(await call("pm", "sync_connection", { tool: "salesforce" })).toMatchObject({ ok: true });
    expect(h.synced).toEqual(["salesforce"]);
    expect((await call("pm", "sync_connection", { tool: "hubspot" })).error).toMatch(/isn't connected/);
    expect((await call("pm", "sync_connection")).error).toMatch(/tool or review_source/);
  });

  it("keeps a source's key at the address it was made for", async () => {
    expect(await call("admin", "save_review_source", { source: "Forum", settings: { baseUrl: "https://evil.test" } })).toMatchObject({ ok: false, saved: false });
    expect(await call("admin", "save_review_source", { source: "Forum", name: "Community", settings: { query: "slow" } })).toMatchObject({ ok: true, source: { name: "Community", settings: { baseUrl: "https://forum.acme.test", query: "slow" } } });
    expect(await call("admin", "save_review_source", { kind: "appstore" })).toMatchObject({ ok: false, open: expect.stringContaining("#reviews") });
    expect(await call("admin", "save_review_source", { kind: "discourse", name: "Public", settings: { baseUrl: "https://public.test" } })).toMatchObject({ ok: true, source: { name: "Public" } });
    expect(await call("admin", "remove_review_source", { source: "Public" })).toEqual({ ok: true, removed: "Public" });
    const reviews = [{ text: "Too slow", id: "r1", rating: 2 }, { text: "Love it", date: "2026-12-01", customer: "Acme" }];
    expect((await call("admin", "import_reviews", { reviews: [{ text: "x" }] })).error).toMatch(/id or a date/);
    expect((await call("admin", "import_reviews", { reviews })).result).toMatch(/^2 added/);
    expect((await call("admin", "import_reviews", { reviews })).ok).toBe(true);
    expect(await db.$count(signals, eq(signals.workspaceId, ws))).toBe(2);
  });

  it("changes, tests and deletes a webhook", async () => {
    const webhook = "https://hooks.acme.test/a";
    expect((await call("admin", "update_webhook", { webhook, events: ["nope"] })).error).toMatch(/There are: /);
    expect(await call("admin", "update_webhook", { webhook, on: false, events: ["item.merged"] })).toMatchObject({ webhook: { on: false, events: ["item.merged"] } });
    expect(await call("admin", "send_test", { webhook })).toMatchObject({ ok: true, delivered: false, result: expect.stringContaining("500") });
    expect(h.sent).toEqual([webhook]);
    expect(await call("admin", "delete_webhook", { webhook })).toMatchObject({ deleted: webhook });
    expect((await call("admin", "list_connections")).webhooks).toEqual([]);
  });

  it("disconnects a tool, and takes keys and apps away", async () => {
    expect(await call("admin", "disconnect_tool", { tool: "gong" })).toMatchObject({ disconnected: "Gong", connect_again: expect.stringContaining("#gong") });
    expect(await tool("gong")).toMatchObject({ connected: false });
    for (const t of ["github", "linear", "jira", "salesforce", "discord", "stripe", "servicenow", "posthog"]) expect((await call("admin", "disconnect_tool", { tool: t })).ok, t).toBe(true);
    expect((await call("viewer", "list_connections")).tools.filter((t: { connected: boolean }) => t.connected)).toEqual([]);

    const [app] = await db.insert(oauthClients).values({ name: "Claude", clientId: `shared-${tag}`, secretHash: "x", redirectUris: [] }).returning();
    await db.insert(oauthRefreshTokens).values([users.pm!, users.viewer!].map(u => ({ clientId: app!.id, workspaceUserId: u, tokenHash: `${u}-${tag}`, scopes: ["read"], expiresAt: new Date(Date.now() + 1e6) })) as Array<typeof oauthRefreshTokens.$inferInsert>);
    expect((await call("viewer", "list_access")).connected_apps).toHaveLength(2);
    expect(await call("admin", "revoke_access", { app: "Claude", teammate: "pm" })).toMatchObject({ disconnected: "Claude", teammate: "pm" });
    expect((await call("pm", "disconnect_app", { app: "Claude" })).error).toMatch(/none yet/);
    expect(await call("viewer", "disconnect_app", { app: "Claude" })).toMatchObject({ disconnected: "Claude" });
    expect((await call("viewer", "list_access")).connected_apps).toEqual([]);
    expect(await call("admin", "revoke_access", { api_key: "viewer" })).toMatchObject({ revoked: "viewer" });
    expect((await rpc("viewer", "tools/list")).result).toBeUndefined();
  });
});
