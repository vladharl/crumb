import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";

// Rules, teams, alerts and auto-fix over MCP, end to end against Postgres.
// GitHub and Slack are answered here. What matters most: only a connection that may
// change settings lets a fix go live unread, and a team in use goes only after a first call said so.

const h = vi.hoisted(() => ({ down: false, problem: null as string | null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/entitlements", async (orig) => ({ ...(await orig<object>()), hasFeature: () => true, integrationsAllowed: () => true }));
vi.mock("@/lib/dashboards-db", async (orig) => ({ ...(await orig<object>()), slackChannelsFor: async () => [{ id: "C0123ABCD", name: "product" }] }));
vi.mock("@/lib/fix/repo", async (orig) => ({
  ...(await orig<object>()),
  listRepo: async (_a: unknown, _r: string, saved: string[]) => {
    if (h.down) throw new Error("down");
    const files = ["src/pay/card.ts", "src/list.ts"], all = [...files, "src", "src/pay"];
    return { files, folders: [], gone: saved.filter(p => !all.includes(p)), partial: false };
  },
}));
vi.mock("@/lib/fix/run", async (orig) => ({
  ...(await orig<object>()),
  fixAvailable: (w: { githubAppInstallId: string | null }) => !!w.githubAppInstallId,
  fixProblem: async () => h.problem,
  fixSetup: async () => ({ workflow: "ok", approvals: 1, checked: true, actions: false, shipped: false }),
}));

import { accountUsers, accounts, apiKeys, db, flowDecisions, items, productAreas, queues, routingRules, signalAlertRules, signals, signalTopics, workspaces, workspaceUsers } from "@crumb/db";
import { newApiKey } from "@/lib/api-keys";
import { POST } from "@/app/api/mcp/route";

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const tag = randomUUID().slice(0, 8);
type Who = "admin" | "settings" | "pmSettings" | "pm" | "viewer" | "other";
const keys = {} as Record<Who, string>;
const mail = (who: Who) => `${who}-${tag}@crumb.test`;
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
const workspace = async () => (await db.select().from(workspaces).where(eq(workspaces.id, ws)))[0]!;
const setFix = (fix: object) => db.update(workspaces).set({ fix: { repo: "acme/app", ...fix } }).where(eq(workspaces.id, ws));
const order = async () => (await call("pm", "list_rules")).rules.map((r: { name: string }) => r.name);

describe.skipIf(!reachable && !process.env.CI)("automation over MCP (db)", () => {
  beforeAll(async () => {
    ws = (await db.insert(workspaces).values({ slug: `mcpa-${tag}`, name: "Automation", githubAppInstallId: `7${Date.now()}`, githubDefaultRepo: "acme/app" }).returning({ id: workspaces.id }))[0]!.id;
    const far = (await db.insert(workspaces).values({ slug: `mcpb-${tag}`, name: "Other" }).returning({ id: workspaces.id }))[0]!.id;
    for (const [who, role, workspaceId] of [["admin", "admin", ws], ["pm", "pm", ws], ["viewer", "viewer", ws], ["other", "admin", far]] as const) {
      const [u] = await db.insert(workspaceUsers).values({ workspaceId, email: mail(who), name: who, initials: "U", role }).returning({ id: workspaceUsers.id });
      const k = newApiKey(); keys[who] = k.raw;
      await db.insert(apiKeys).values({ workspaceId, createdByWorkspaceUserId: u!.id, name: who, tokenHash: k.hash, prefix: k.prefix });
    }
    // The same admin and pm, with a key that may change settings.
    for (const [who, as] of [["settings", "admin"], ["pmSettings", "pm"]] as const) {
      const [u] = await db.select({ id: workspaceUsers.id }).from(workspaceUsers).where(eq(workspaceUsers.email, mail(as)));
      const k = newApiKey(); keys[who] = k.raw;
      await db.insert(apiKeys).values({ workspaceId: ws, createdByWorkspaceUserId: u!.id, name: who, tokenHash: k.hash, prefix: k.prefix, scopes: ["read", "write", "settings"] });
    }
    const [mobile] = await db.insert(productAreas).values({ workspaceId: ws, name: "Mobile" }).returning({ id: productAreas.id });
    const [login] = await db.insert(productAreas).values({ workspaceId: ws, name: "Login", parentId: mobile!.id }).returning({ id: productAreas.id });
    const [acme] = await db.insert(accounts).values({ workspaceId: ws, name: "Acme" }).returning({ id: accounts.id });
    const [kim] = await db.insert(accountUsers).values({ workspaceId: ws, accountId: acme!.id, email: `kim-${tag}@acme.test`, name: "Kim", initials: "K" }).returning({ id: accountUsers.id });
    const rows = [["bug", "widget", "The refund button is broken", login!.id], ["bug", "slack", "List is empty", null], ["idea", "widget", "Dark mode", null]] as const;
    for (const [i, [type, source, title, productAreaId]] of rows.entries()) {
      const [it] = await db.insert(items).values({ workspaceId: ws, seq: i + 1, shortId: `FB-${i + 1}`, title, body: "Please look at this", type, status: "open", accountId: acme!.id, submitterId: kim!.id, source, productAreaId } as typeof items.$inferInsert).returning({ id: items.id });
      if (i === 0) await db.insert(flowDecisions).values({ workspaceId: ws, itemId: it!.id, ruleName: "Old rule", type: "bug", wanted: "fix", lane: "person", stopped: "topic" });
    }
    await db.insert(signalTopics).values({ workspaceId: ws, name: "Sign-in" });
    await db.insert(signals).values({ workspaceId: ws, kind: "appstore", externalId: tag, body: "Can't sign in", rating: 1, occurredAt: new Date(Date.now() - 86_400_000), platform: "ios" } as typeof signals.$inferInsert);
  });
  afterAll(async () => {
    await db.delete(items).where(eq(items.workspaceId, ws));
    await db.delete(workspaces).where(sql`slug in (${`mcpa-${tag}`}, ${`mcpb-${tag}`})`);
  });

  it("adds, orders, changes and deletes rules", async () => {
    expect(await call("admin", "save_team", { name: "Support", answer_within_hours: 4, reminder_to: "me" })).toMatchObject({ ok: true, team: "Support" });
    expect((await call("pm", "save_rule", { types: ["bug"], team: "Support" })).error).toMatch(/role can't change rules/);
    expect((await call("admin", "save_rule", { types: ["bug"] })).error).toBe("Pick where the rule sends it.");
    expect((await call("admin", "save_rule", { types: ["bug"], team: "Sales" })).error).toMatch(/There are: Support/);
    expect((await call("admin", "save_rule", { sources: ["fax"], team: "Support" })).error).toMatch(/No source "fax"/);
    // Not offered, so it isn't named either.
    expect((await call("admin", "save_rule", { sources: ["fax"], team: "Support" })).error).not.toMatch(/zendesk/i);

    const made = await call("admin", "save_rule", { types: ["bug"], areas: ["Mobile"], team: "support" });
    expect(made).toMatchObject({ ok: true, rule: { name: "Bugs to Support", position: 1, on: true, when: "Bugs in Mobile", team: "Support", handled_by: null } });
    expect(await call("admin", "save_rule", { name: "Rest", handled_by: "teammate", assignee: mail("pm") })).toMatchObject({ ok: true, rule: { position: 2, assignee: mail("pm"), handled_by: "teammate" } });
    expect(await call("admin", "save_rule", { name: "Ideas", types: ["idea"], handled_by: "product_team", position: 1 })).toMatchObject({ rule: { position: 1 } });
    expect(await order()).toEqual(["Ideas", "Bugs to Support", "Rest"]);

    const list = await call("viewer", "list_rules");
    expect(list).toMatchObject({ requests_looked_at: 3, no_rule_fits: 0, rules: [{ would_take: 1 }, { would_take: 1 }, { would_take: 1 }] });
    expect(list.can_use.sources).not.toContain("zendesk");

    // Only what is named changes.
    expect(await call("admin", "save_rule", { rule: "Bugs to Support", areas: [], sources: ["Slack"], on: false })).toMatchObject({ rule: { name: "Bugs to Support", on: false, types: ["bug"], sources: ["slack"], areas: [], team: "Support" } });
    expect(await call("admin", "save_rule", { rule: "Rest", position: 1 })).toMatchObject({ note: expect.stringContaining("never run") });
    expect((await call("admin", "save_rule", { rule: "Rest", assignee: "none", handled_by: "none" })).error).toBe("Pick where the rule sends it.");
    expect((await call("other", "delete_rule", { rule: "Rest" })).error).toMatch(/There are none yet/);
    expect((await call("pm", "delete_rule", { rule: "Rest" })).error).toMatch(/role/);
    expect(await call("admin", "delete_rule", { rule: "Rest" })).toEqual({ ok: true, deleted: "Rest" });
    expect(await order()).toEqual(["Ideas", "Bugs to Support"]);
  });

  it("tries rules without changing anything", async () => {
    const before = await db.select().from(routingRules).where(eq(routingRules.workspaceId, ws));
    expect(await call("pm", "try_rules", { keywords: ["refund"] })).toMatchObject({ when: "Requests that mention refund", would_take: 1, of: 3, examples: [{ short_id: "FB-1" }] });
    expect(await call("pm", "try_rules", { rule: "Ideas", types: ["bug"] })).toMatchObject({ would_take: 2 });
    const all = await call("pm", "try_rules");
    expect(all.requests).toBe(3);
    expect(all.examples.find((e: { short_id: string }) => e.short_id === "FB-3")).toMatchObject({ rule: "Ideas", place: "Product team" });
    expect((await call("viewer", "try_rules")).error).toMatch(/role/);
    expect(await db.select().from(routingRules).where(eq(routingRules.workspaceId, ws))).toEqual(before);
  });

  it("changes teams, and deletes one in use with a code", async () => {
    expect(await call("admin", "save_team", { team: "Support", name: "Helpdesk" })).toMatchObject({ team: "Helpdesk" });
    expect(await call("viewer", "list_teams")).toMatchObject({ usual_hours: 24, teams: [{ name: "Helpdesk", answer_within_hours: 4, reminder_to: mail("admin"), requests: 0 }] });
    await call("admin", "save_team", { team: "Helpdesk", answer_within_hours: 0, reminder_to: "none" });
    expect((await call("pm", "list_teams")).teams[0]).toMatchObject({ answer_within_hours: null, reminder_to: null });
    expect((await call("pm", "save_team", { name: "Mine" })).error).toMatch(/role/);
    const used = await call("admin", "delete_team", { team: "Helpdesk" });
    expect(used).toMatchObject({ ok: false, rules: 1, open: expect.stringContaining("/automation/reply-times") });
    expect((await call("admin", "delete_team", { team: "Helpdesk", code: "no" })).error).toMatch(/Nothing happened/);
    expect(await db.$count(queues, eq(queues.workspaceId, ws))).toBe(1);
    expect(await call("admin", "delete_team", { team: "Helpdesk", code: used.code })).toMatchObject({ ok: true, deleted: "Helpdesk", rules_without_a_team: 1 });
    expect(await db.$count(queues, eq(queues.workspaceId, ws))).toBe(0);
    await call("admin", "save_team", { name: "Empty" });
    expect(await call("admin", "delete_team", { team: "Empty" })).toEqual({ ok: true, deleted: "Empty" });
  });

  it("sets auto-fix, and lets fixes go live unread only with the settings scope", async () => {
    h.problem = "needs_approval";
    expect((await call("admin", "set_auto_fix", { mode: "draft" })).error).toBeTruthy();
    h.problem = null;
    expect(await call("admin", "set_auto_fix", { mode: "draft", max_lines: 6, protect: ["/src/pay/", "src/typo"] })).toMatchObject({ ok: true, mode: "draft", max_lines: 6, protected: ["src/pay", "src/typo"], not_in_repository: ["src/typo"] });
    expect(await call("admin", "set_auto_fix", { unprotect: ["src/typo"] })).toMatchObject({ mode: "draft", max_lines: 6, protected: ["src/pay"] });
    expect((await call("admin", "set_auto_fix", { unprotect: ["src/x"] })).error).toMatch(/It has: src\/pay/);
    expect((await call("admin", "set_auto_fix", { max_lines: 9999 })).error).toMatch(/goes from 2 to/);
    const got = await call("admin", "get_auto_fix", { find: "pay" });
    expect(got).toMatchObject({ mode: "draft", github: { workflow_file: "ok", approvals_required: 1 }, files: { found: 2, paths: [{ path: "src/pay", protected: true }, { path: "src/pay/card.ts", protected: true }] } });
    h.down = true;
    expect((await call("admin", "get_auto_fix", { find: "" })).error).toMatch(/Couldn't load the files/);
    expect(await call("admin", "set_auto_fix", { protect: ["src/list.ts"] })).toMatchObject({ protected: ["src/pay", "src/list.ts"], note: expect.stringContaining("didn't answer") });
    h.down = false;

    const noScope = /can't change settings/, unread = { ships_without_approval: expect.stringContaining("Nobody reads") };
    expect((await call("admin", "set_auto_fix", { mode: "ship" })).error).toMatch(noScope);
    expect((await call("pmSettings", "set_auto_fix", { mode: "ship" })).error).toMatch(/role/);
    h.problem = "needs_approval";
    expect((await call("settings", "set_auto_fix", { mode: "ship" })).error).toBeTruthy();
    h.problem = null;
    expect((await workspace()).fix?.dial).toBe("draft");
    // It starts at 3 a day, as on the page, and the answer says so.
    expect(await call("settings", "set_auto_fix", { mode: "ship", max_per_day: 5 })).toMatchObject({ ok: true, mode: "ship", max_per_day: 3, protected: ["src/pay", "src/list.ts"], ...unread });
    expect((await workspace()).fix?.dial).toBe("ship");
    await setFix({ dial: "ship", lines: 6, never: ["src/pay"], paused: { at: new Date().toISOString(), bad: 1, of: 1 } });
    for (const args of [{ max_lines: 8 }, { unprotect: ["src/pay"] }, { resume: true }]) expect((await call("admin", "set_auto_fix", args)).error).toMatch(noScope);
    expect((await workspace()).fix).toMatchObject({ lines: 6, never: ["src/pay"], paused: { bad: 1 } });
    expect((await call("admin", "save_rule", { types: ["bug"], handled_by: "auto_fix" })).error).toMatch(noScope);
    expect(await call("admin", "set_auto_fix", { max_lines: 4, protect: ["src/list.ts"] })).toMatchObject({ ok: true, mode: "ship", max_lines: 4 });

    expect(await call("settings", "set_auto_fix", { max_lines: 8 })).toMatchObject({ ok: true, max_lines: 8, ...unread });

    // Turning it down never waits for the right person.
    expect((await call("pm", "set_auto_fix", { max_lines: 2 })).error).toMatch(/only turn auto-fix down/);
    expect((await call("viewer", "set_auto_fix", { mode: "off" })).error).toMatch(/role/);
    expect(await call("pm", "set_auto_fix", { mode: "watch" })).toMatchObject({ ok: true, mode: "watch" });
    expect((await call("pm", "set_auto_fix", { mode: "draft" })).error).toMatch(/role/);
    expect(await call("admin", "get_auto_fix")).toMatchObject({ stopped_by_crumb: { went_wrong: 1 } });
    expect((await call("admin", "set_auto_fix", { resume: true, mode: "draft" })).error).toMatch(/alone/);
    expect(await call("admin", "set_auto_fix", { resume: true })).toMatchObject({ ok: true, resumed: true });
    expect((await workspace()).fix?.paused).toBeNull();
    // Moving or renaming a rule that is on already feeds no new fix.
    expect(await call("admin", "save_rule", { name: "Fixes", types: ["bug"], handled_by: "auto_fix" })).toMatchObject({ ok: true });
    await setFix({ dial: "ship" });
    expect(await call("admin", "save_rule", { rule: "Fixes", position: 1 })).toMatchObject({ ok: true, rule: { position: 1 } });
    expect(await call("admin", "save_rule", { rule: "Fixes", types: [] })).toMatchObject({ error: expect.stringMatching(noScope) });
    expect(await call("admin", "save_rule", { rule: "Fixes", on: false })).toMatchObject({ ok: true, rule: { on: false } });
    expect(await call("admin", "save_rule", { rule: "Fixes", on: true })).toMatchObject({ error: expect.stringMatching(noScope) });
    expect(await call("settings", "save_rule", { rule: "Fixes", on: true })).toMatchObject({ ok: true, rule: { on: true }, ...unread });
    await setFix({ dial: "ship", paused: { at: new Date().toISOString(), bad: 1, of: 1 } });
    expect(await call("settings", "set_auto_fix", { resume: true })).toMatchObject({ ok: true, resumed: true, ...unread });
  });

  it("switches the decision log and the suggestions", async () => {
    expect((await call("pm", "set_automation", { decision_log: true })).error).toMatch(/role/);
    expect((await call("admin", "set_automation")).error).toMatch(/Say what/);
    expect(await call("admin", "set_automation", { decision_log: true, checks: ["find_duplicates"] })).toEqual({ ok: true, decision_log: true, suggestions: true, checks: ["find_duplicates"] });
    expect((await call("admin", "set_automation", { checks: ["nope"] })).error).toMatch(/find_duplicates/);
    expect(await call("admin", "set_automation", { suggestions: false })).toMatchObject({ decision_log: true, suggestions: false, checks: ["find_duplicates"] });
    expect((await workspace()).workflow).toEqual({ requireDecision: true });
    expect((await call("pm", "list_rules")).decision_log).toBe(true);
  });

  it("says what Crumb did and why", async () => {
    const { log } = await call("viewer", "get_automation_log", { show: "sorted" });
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ kind: "sorted", why: "Rule: Old rule. A person should see this topic first", link: expect.stringContaining("/thread/FB-1") });
    expect((await call("viewer", "get_automation_log", { show: "alerts" })).log).toEqual([]);
    expect((await call("other", "get_automation_log")).log).toEqual([]);
  });

  it("adds, changes and deletes alerts", async () => {
    expect((await call("viewer", "save_alert", { name: "X" })).error).toMatch(/role/);
    expect((await call("pm", "save_alert", { name: "X", source: "reddit" })).error).toMatch(/some from: appstore/);
    expect((await call("pm", "save_alert", { name: "X", window_hours: 3 })).error).toMatch(/1, 6, 24/);
    expect((await call("pm", "save_alert", { name: "X", slack_channel: "secret" })).error).toMatch(/isn't in #secret/);
    expect(await call("pm", "save_alert", { name: "Any spike" })).toMatchObject({ ok: true, on: true });
    expect((await call("viewer", "list_alerts")).alerts).toMatchObject([{ name: "Any spike", topic: "each", email: [mail("pm")], window_hours: 1, sensitivity: "normal" }]);

    expect(await call("pm", "save_alert", { alert: "Any spike", name: "Login", topic: "sign-in", alert_on: "more_complaints", source: "appstore", window_hours: 6, slack_channel: "#product", email: [] })).toMatchObject({ ok: true });
    await call("pm", "save_alert", { alert: "Login", on: false });
    const { alerts } = await call("pm", "list_alerts");
    expect(alerts).toMatchObject([{ name: "Login", on: false, topic: "Sign-in", alert_on: "more_complaints", source: "appstore", window_hours: 6, email: [], slack_channel: "product" }]);
    expect((await call("pm", "save_alert", { alert: "Login", slack_channel: "none" })).error).toMatch(/Send it somewhere/);
    expect((await call("other", "delete_alert", { alert: alerts[0].alert_id })).error).toMatch(/No alert/);
    expect(await call("pm", "delete_alert", { alert: "Login" })).toEqual({ ok: true, deleted: "Login" });
    expect(await db.$count(signalAlertRules, eq(signalAlertRules.workspaceId, ws))).toBe(0);
  });
});
