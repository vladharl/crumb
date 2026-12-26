import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";

// Reports, saved views, dashboards and topics over MCP, end to end against
// Postgres. What matters most: a role without ARR gets no amount and no order
// built on one, and one person's views stay theirs.

const h = vi.hoisted(() => ({ summaries: [] as string[] }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/dashboards-db", async (orig) => ({ ...(await orig<object>()), slackChannelsFor: async () => [{ id: "C0123ABCD", name: "product" }] }));
vi.mock("@/lib/summaries", async (orig) => ({ ...(await orig<object>()), startSummary: (_w: unknown, _u: string, kind: string) => { h.summaries.push(kind); } }));

import { accountUsers, accounts, aiSummaries, apiKeys, customRoles, dashboards, db, initiatives, items, productAreas, replies, savedViews, signals, signalTopics, statusEvents, workspaces, workspaceUsers } from "@crumb/db";
import { newApiKey } from "@/lib/api-keys";
import { POST } from "@/app/api/mcp/route";

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const tag = randomUUID().slice(0, 8);
type Who = "admin" | "pm" | "noArr" | "viewer" | "other";
const keys = {} as Record<Who, string>, users = {} as Record<Who, string>;
const mail = (who: Who) => `${who}-${tag}@crumb.test`;
let ws = "", topicId = "";
const said: string[] = [];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(who: Who, name: string, args: Record<string, unknown> = {}): Promise<any> {
  const res = await (await POST(new Request("http://localhost/api/mcp", {
    method: "POST", headers: { authorization: `Bearer ${keys[who]}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }))).json();
  if (res.error) return { error: res.error.message };
  return res.result.isError ? { error: res.result.content[0].text as string } : JSON.parse(res.result.content[0].text);
}
const names = (rows: Array<{ name: string }>) => rows.map(r => r.name);

describe.skipIf(!reachable && !process.env.CI)("reports over MCP (db)", () => {
  beforeAll(async () => {
    ws = (await db.insert(workspaces).values({ slug: `mcpr-${tag}`, name: "Reports" }).returning({ id: workspaces.id }))[0]!.id;
    const far = (await db.insert(workspaces).values({ slug: `mcps-${tag}`, name: "Other" }).returning({ id: workspaces.id }))[0]!.id;
    const [role] = await db.insert(customRoles).values({ workspaceId: ws, name: "No revenue", baseRole: "pm", deny: ["arr.view"] }).returning({ id: customRoles.id });
    for (const [who, base, workspaceId, customRoleId] of [["admin", "admin", ws, null], ["pm", "pm", ws, null], ["noArr", "pm", ws, role!.id], ["viewer", "viewer", ws, null], ["other", "admin", far, null]] as const) {
      const [u] = await db.insert(workspaceUsers).values({ workspaceId, email: mail(who), name: who, initials: "U", role: base, customRoleId } as typeof workspaceUsers.$inferInsert).returning({ id: workspaceUsers.id });
      const k = newApiKey(); keys[who] = k.raw; users[who] = u!.id;
      await db.insert(apiKeys).values({ workspaceId, createdByWorkspaceUserId: u!.id, name: who, tokenHash: k.hash, prefix: k.prefix });
    }
    const [big, small] = await db.insert(accounts).values([["Acme", 7_777_700], ["Zed", 100_000]].map(([name, arrCents]) => ({ workspaceId: ws, name: String(name), arrCents: Number(arrCents), arrSource: "manual" }))).returning({ id: accounts.id });
    const [kim, lee] = await db.insert(accountUsers).values([big!, small!].map((a, i) => ({ workspaceId: ws, accountId: a.id, email: `p${i}-${tag}@a.test`, name: `P${i}`, initials: "P" }))).returning({ id: accountUsers.id });
    const [area] = await db.insert(productAreas).values({ workspaceId: ws, name: "Billing", position: 0 }).returning({ id: productAreas.id });
    const rows = [["Dark mode", "idea", "open", big!, kim!, null], ["CSV, \"wide\"\nexport", "idea", "shipped", big!, kim!, null], ["Crash", "bug", "open", small!, lee!, area!.id]] as const;
    for (const [i, [title, type, status, a, by, areaId]] of rows.entries()) {
      const at = new Date(Date.now() - 10 * 86_400_000);
      const [it] = await db.insert(items).values({ workspaceId: ws, seq: i + 1, shortId: `FB-${i + 1}`, title, body: title, type, status, accountId: a.id, submitterId: by.id, createdAt: at, productAreaId: areaId, source: null } as typeof items.$inferInsert).returning({ id: items.id });
      if (i === 0) await db.insert(replies).values({ itemId: it!.id, workspaceUserId: users.pm, body: "Hi", createdAt: new Date(at.getTime() + 6 * 3_600_000) } as typeof replies.$inferInsert);
      if (status === "shipped") await db.insert(statusEvents).values(["planned", "shipped"].map((toStatus, n) => ({ itemId: it!.id, fromStatus: n ? "planned" : "open", toStatus, reason: n ? null : "Asked often", byWorkspaceUserId: users.pm, at: new Date(at.getTime() + (n + 1) * 86_400_000) }) as typeof statusEvents.$inferInsert));
    }
    await db.insert(initiatives).values([["Themes", "open", "now"], ["Old", "shipped", "now"]].map(([name, status, col], i) => ({ workspaceId: ws, seq: i + 1, shortId: `IN-${i + 1}`, name: name!, status: status!, roadmapColumn: col! }) as typeof initiatives.$inferInsert));
    [{ id: topicId }] = await db.insert(signalTopics).values({ workspaceId: ws, name: "Login", status: "emerging", origin: "ai" }).returning({ id: signalTopics.id }) as [{ id: string }];
    const versions = ["1.0", "1.0", "1.1", "1.1"];
    said.push(...(await db.insert(signals).values(versions.map((appVersion, i) => ({
      workspaceId: ws, kind: "appstore", externalId: `${tag}-${i}`, body: i % 2 ? "Can't sign in" : "Love it", rating: i % 2 ? 1 : 5, occurredAt: new Date(Date.now() - 86_400_000 * (i + 1)), platform: "ios", appVersion,
      ...(i === 1 ? { topicId, topicSource: "ai", readAt: new Date(), sentiment: -0.8 } : {}),
    }) as typeof signals.$inferInsert)).returning({ id: signals.id })).map(r => r.id));
  });
  afterAll(async () => {
    await db.delete(items).where(eq(items.workspaceId, ws));
    await db.delete(workspaces).where(sql`slug in (${`mcpr-${tag}`}, ${`mcps-${tag}`})`);
  });

  it("gives the numbers behind each card, with filters by name", async () => {
    const r = await call("pm", "get_report");
    expect(r).toMatchObject({ range: "Last 3 months", numbers: { new_requests: 3, open_now: 2, median_first_reply_hours: 6 }, funnel: { received: 3, replied: 1, shipped: 1 }, not_told: { n: 1, rows: [{ short_id: "FB-2", arr_usd: 77_777 }] } });
    expect((await call("pm", "get_report", { parts: ["numbers"], customer: "zed", compare_with: "everything" }))).toMatchObject({ numbers: { new_requests: 1 }, compared_with: { numbers: { new_requests: 3 } } });
    expect(await call("pm", "get_report", { parts: ["type_and_source"], area: "Billing" })).toMatchObject({ type_and_source: { types: [{ key: "bug", n: 1 }] } });
    expect(await call("pm", "get_report", { parts: ["decisions", "customer"], customer: "Acme" })).toMatchObject({ customer: { name: "Acme", arr_usd: 77_777 } });
    for (const [args, says] of [[{ parts: ["nope"] }, /No part nope/], [{ customer: "Nobody" }, /No customer/], [{ from: "soon" }, /must be a day/], [{ source: "fax" }, /Sources here: widget/], [{ parts: ["customer"] }, /customer argument/], [{ tag: "x" }, /No tag/]] as const) {
      expect((await call("pm", "get_report", args)).error).toMatch(says);
    }
    expect((await call("other", "get_report", { parts: ["numbers", "top_customers"] }))).toMatchObject({ numbers: { new_requests: 0 }, top_customers: [] });
  });

  it("answers every part", async () => {
    const list = [...(await call("pm", "get_report", { parts: ["nope"] })).error.matchAll(/[a-z_]{4,}/g)].map(m => m[0]).filter(k => !["part", "nope", "some"].includes(k));
    expect(list.length).toBeGreaterThan(25);
    for (let i = 0; i < list.length; i += 12) {
      const parts = list.slice(i, i + 12), r = await call("pm", "get_report", { parts, customer: "Acme" });
      expect(r.error).toBeUndefined();
      const got = [...Object.keys(r), ...(r.needs_crumb_ai ?? [])];
      expect(parts.filter(k => !got.includes(k))).toEqual([]);
    }
  });

  it("hides every amount, and what is built on one, from a role without ARR", async () => {
    const all = await call("noArr", "get_report", { parts: ["numbers", "what_to_build", "not_told", "by_status", "open_by_age", "products", "top_customers", "by_customer_size"] });
    expect(all.hidden_from_your_role).toEqual(["top_customers", "by_customer_size"]);
    expect(all.numbers.arr_with_open_requests_usd).toBeNull();
    expect(JSON.stringify(all)).not.toMatch(/77777|7777700|1000\b|100000/);
    for (const a of [{ customer_size: "enterprise" }, { rank_by: "arr" }, { compare_with: "size:smb" }]) expect((await call("noArr", "get_report", a)).error).toMatch(/ARR/);
    expect((await call("noArr", "save_view", { page: "inbox", name: "Rich", state: { filters: [{ field: "ARR", value: 5 }] } })).error).toMatch(/ARR/);
    expect((await call("noArr", "save_view", { page: "roadmap", name: "Rich", state: { sort: "arr" } })).error).toMatch(/ARR/);
    expect((await call("noArr", "export_report", { what: "customers" })).csv).not.toMatch(/77777/);
  });

  it("exports with paging that keeps a line break inside a cell", async () => {
    const first = await call("pm", "export_report", { what: "requests", limit: 2 });
    expect(first).toMatchObject({ rows: 3, next_offset: 2, download: expect.stringContaining("/insights/export?") });
    const rest = await call("pm", "export_report", { what: "requests", limit: 2, offset: 2 });
    expect(rest.next_offset).toBeNull();
    expect(`${first.csv}\n${rest.csv}`).toContain('"CSV, ""wide""\nexport"');
    expect((await call("pm", "export_report", { what: "customers", tag: "x" })).error).toMatch(/doesn't take tag/);
    expect(await call("pm", "export_report", { what: "decisions" })).toMatchObject({ rows: 1, csv: expect.stringContaining("Asked often") });
  });

  it("saves, opens, shares and deletes views", async () => {
    const saved = await call("pm", "save_view", { page: "inbox", name: "My bugs", state: { tab: "all", filters: [{ field: "Type", value: ["Bug"] }] } });
    expect(saved).toMatchObject({ ok: true, shared_with: "me" });
    expect((await call("pm", "list_inbox", { view: "my bugs" })).requests.map((r: { short_id: string }) => r.short_id)).toEqual(["FB-3"]);
    expect((await call("admin", "list_inbox", { view: "My bugs" })).error).toMatch(/No view/);
    expect((await call("pm", "save_view", { page: "inbox", name: "Empty", state: {} })).error).toMatch(/how the page opens/);
    expect((await call("pm", "save_view", { page: "inbox", name: "Odd", state: { layout: "list" } })).error).toMatch(/layout/);

    expect(await call("pm", "save_view", { page: "inbox", view: "My bugs", share_with: [mail("admin")] })).toMatchObject({ shared_with: "some" });
    expect((await call("admin", "list_inbox", { view: "My bugs" })).total).toBe(1);
    expect((await call("noArr", "list_inbox", { view: "My bugs" })).error).toMatch(/No view/);
    expect((await call("admin", "delete_view", { page: "inbox", view: "My bugs" })).error).toMatch(/someone else's/);
    expect((await call("viewer", "save_view", { page: "inbox", name: "All", state: { tab: "all" }, share_with: ["everyone"] })).error).toMatch(/role/);

    await call("pm", "save_view", { page: "inbox", view: "My bugs", state: { tab: "all", filters: [{ field: "Type", value: ["Idea"] }] } });
    const listed = await call("pm", "list_saved_views", { page: "inbox" });
    expect(listed.inbox).toMatchObject([{ name: "My bugs", mine: true, shared_with: ["admin"], tab: "all", filters: "Type is Idea" }]);
    expect(listed.filter_fields.map((f: { field: string }) => f.field)).toEqual(expect.arrayContaining(["Status", "Customer"]));

    // A view keeps its columns and its sort. Someone who can't see ARR opens it without them.
    await call("pm", "save_view", { page: "inbox", name: "By ARR", state: { tab: "all", sort: "ARR", reverse: true, columns: ["Customer", "ARR"] }, share_with: ["everyone"] });
    const kept = async (who: Parameters<typeof call>[0]) => (await call(who, "list_saved_views", { page: "inbox" })).inbox.find((v: { name: string }) => v.name === "By ARR");
    expect(await kept("pm")).toMatchObject({ sort: "ARR", reverse: true, columns: ["Customer", "ARR"] });
    expect(await kept("noArr")).toMatchObject({ sort: "newest", columns: ["Customer"] });
    expect((await call("noArr", "list_inbox", { view: "By ARR" })).requests[0].columns).toEqual({ Customer: expect.any(String) });
    expect(await call("pm", "delete_view", { page: "inbox", view: "By ARR" })).toMatchObject({ deleted: "By ARR" });

    await call("pm", "save_view", { page: "roadmap", name: "Shipped", state: { filters: [{ field: "Stage", value: "Shipped" }] }, share_with: ["everyone"] });
    expect(names((await call("viewer", "list_roadmap_items", { view: "shipped" })).items)).toEqual(["Old"]);
    expect(names((await call("viewer", "list_roadmap_items", { filters: [{ field: "Name", op: "has", value: "the" }] })).items)).toEqual(["Themes"]);

    expect(await call("pm", "save_view", { page: "reports", name: "Zed loop", state: { section: "loop", customer: "Zed" }, share_with: ["everyone"] })).toMatchObject({ ok: true });
    const opened = await call("viewer", "get_report", { view: "Zed loop" });
    expect(opened).toMatchObject({ view: "Zed loop", numbers: { new_requests: 1 }, waiting_longest: [{ short_id: "FB-3" }] });
    expect((await call("viewer", "delete_view", { page: "reports", view: "Zed loop" })).error).toMatch(/owner or an admin/);
    expect(await call("admin", "delete_view", { page: "reports", view: "Zed loop" })).toMatchObject({ ok: true });
    expect(await call("pm", "delete_view", { page: "inbox", view: "My bugs" })).toMatchObject({ ok: true });
    expect(await db.select().from(savedViews).where(eq(savedViews.workspaceId, ws))).toHaveLength(1);
  });

  it("makes a dashboard, changes only what is named, and sends it to the right people", async () => {
    const row = async () => (await db.select().from(dashboards).where(eq(dashboards.workspaceId, ws)))[0]!;
    const weekly = { every: "week", weekday: "friday", hour: 8, time_zone: "America/New_York", email: ["me", mail("admin")], slack_channel: "#product" };
    for (const [args, says] of [[{ name: "X", cards: ["pie"] }, /No card pie/], [{ cards: ["kpis"] }, /name is required/], [{ name: "X", schedule: { every: "week" } }, /who gets it/], [{ name: "X", schedule: { ...weekly, time_zone: "Mars" } }, /time zone/], [{ name: "X", schedule: { ...weekly, slack_channel: "nope" } }, /Invite @Crumb/], [{ name: "X", filters: { color: "red" } }, /color/]] as const) {
      expect((await call("pm", "save_dashboard", args)).error).toMatch(says);
    }
    expect((await call("viewer", "save_dashboard", { name: "X", schedule: weekly })).error).toMatch(/only send a dashboard to yourself/);
    expect(await call("pm", "save_dashboard", { name: "Weekly", cards: ["kpis", "topAccounts"], filters: { customer: "Acme" }, schedule: weekly, shared: true })).toMatchObject({ ok: true });
    const made = await row();
    expect(made.schedule).toMatchObject({ freq: "weekly", weekday: 5, hour: 8, tz: "America/New_York", slack: { id: "C0123ABCD" } });
    expect([...made.schedule.recipients!].sort()).toEqual([users.pm, users.admin].sort());

    await call("pm", "save_dashboard", { dashboard: "weekly", name: "Fridays" });
    expect(await row()).toMatchObject({ name: "Fridays", cards: made.cards, query: made.query, shared: true, schedule: made.schedule });
    expect(await call("noArr", "get_report", { dashboard: "Fridays" })).toMatchObject({ dashboard: "Fridays", numbers: { new_requests: 2, arr_with_open_requests_usd: null }, hidden_from_your_role: ["top_customers"] });
    expect((await call("noArr", "list_dashboards")).dashboards).toMatchObject([{ name: "Fridays", mine: false, cards: ["kpis"], slack_channel: "product" }]);
    expect((await call("noArr", "delete_dashboard", { dashboard: "Fridays" })).error).toMatch(/owner or an admin/);
    expect(await call("pm", "delete_dashboard", { dashboard: "Fridays" })).toMatchObject({ ok: true });
    expect(await row()).toBeUndefined();
  });

  it("sets the reply target and reads and starts a summary", async () => {
    expect((await call("viewer", "set_reply_target", { hours: 4 })).error).toMatch(/role/);
    expect((await call("pm", "set_reply_target", { hours: 5 })).error).toMatch(/1, 4, 8/);
    await call("pm", "set_reply_target", { hours: 4 });
    expect(await call("pm", "get_report", { parts: ["numbers"] })).toMatchObject({ numbers: { reply_target: { hours: 4 } } });
    const [acme] = await db.select().from(accounts).where(and(eq(accounts.workspaceId, ws), eq(accounts.name, "Acme")));
    await db.insert(aiSummaries).values({ workspaceId: ws, targetType: "account", targetId: acme!.id, body: { summary: "Wants themes.", points: [] }, itemCount: 2 });
    expect(await call("viewer", "get_summary", { about: "customer", name: "Acme" })).toMatchObject({ summary: "Wants themes.", requests_read: 2, being_written: false });
    expect((await call("viewer", "refresh_summary", { about: "customer", name: "Acme" })).error).toMatch(/Viewers/);
    await call("pm", "refresh_summary", { about: "area", name: "Billing" });
    expect(h.summaries).toEqual(["area"]);
  });

  it("reads and sorts feedback, and leaves dropping a topic that holds some to a person", async () => {
    expect(await call("viewer", "list_topics")).toMatchObject({ feedback: 4, in_no_topic: 3, topics: [{ name: "Login", new_from_ai: true, feedback: 1 }] });
    expect(await call("viewer", "list_feedback", { rating: "low", limit: 1 })).toMatchObject({ total: 2, next_offset: 1, feedback: [{ text: "Can't sign in" }] });
    expect(await call("viewer", "list_feedback", { to_check: true })).toMatchObject({ to_check: [{ feedback_id: said[1], ai_topic: "Login" }] });
    expect(await call("viewer", "compare_releases")).toMatchObject({ platform: "ios", release: { version: "1.1", feedback: 2 }, before: { version: "1.0" } });
    expect((await call("viewer", "add_topic", { name: "Pricing" })).error).toMatch(/role/);

    await call("pm", "add_topic", { name: "Pricing" });
    expect((await call("pm", "place_feedback", { placements: [{ feedback_id: said[3], topic: "Login" }, { feedback_id: randomUUID(), topic: "none" }] })).error).toMatch(/Nothing was changed/);
    expect((await call("other", "place_feedback", { placements: [{ feedback_id: said[3], topic: "none" }] })).error).toMatch(/No feedback/);
    expect(await call("pm", "place_feedback", { placements: [{ feedback_id: said[3], topic: "login" }] })).toMatchObject({ placed: 1 });
    expect(await call("pm", "place_feedback", { checked: true, placements: [{ feedback_id: said[1], topic: "Login", sentiment: "negative" }] })).toMatchObject({ placed: 1 });
    expect(await call("pm", "get_topic_accuracy")).toMatchObject({ topic: { checked: 1, right: 1 }, sentiment: { checked: 1, right: 1 } });

    expect(await call("pm", "update_topic", { topic: "Login", name: "Sign-in", description: "Can't get in" })).toMatchObject({ ok: true });
    for (const how of [{ merge_into: "Pricing" }, { retire: true }]) {
      expect(await call("admin", "update_topic", { topic: "Sign-in", ...how })).toMatchObject({ ok: false, changed: false, feedback_in_it: 2, code: expect.any(String), open_to_decide: expect.stringContaining(`/signals/topics/${topicId}`) });
    }
    expect((await call("viewer", "list_topics", { topic: "Sign-in", history: true }))).toMatchObject({ name: "Sign-in", feedback: 2, versions: expect.any(Array), changes: expect.any(Array) });
    const m = await call("pm", "update_topic", { topic: "Sign-in", merge_into: "Pricing" });
    // The code says merge, so it doesn't retire.
    expect((await call("pm", "update_topic", { topic: "Sign-in", retire: true, code: m.code })).error).toMatch(/Nothing happened/);
    expect(await call("pm", "update_topic", { topic: "Pricing", retire: true })).toMatchObject({ ok: true, retired: "Pricing" });
    const r = await call("pm", "update_topic", { topic: "Sign-in", retire: true });
    expect(await call("pm", "update_topic", { topic: "Sign-in", retire: true, code: r.code })).toMatchObject({ ok: true, retired: "Sign-in" });
  });

  it("previews outcomes, then adds each once", async () => {
    const rows = [{ customer: "Acme", outcome: "churned", date: "2026-11-01", value_usd: 500 }, { customer: "Ghost", outcome: "churned", date: "2026-11-01" }];
    expect(await call("pm", "import_outcomes", { rows })).toEqual({ applied: false, would_add_up_to: 1, skipped: 0, customers_not_in_crumb: ["Ghost"] });
    expect(await call("pm", "get_topic_impact")).toMatchObject({ outcomes_uploaded: 0 });
    expect(await call("pm", "import_outcomes", { rows, apply: true })).toMatchObject({ added: 1, customers_not_in_crumb: 1 });
    expect(await call("pm", "import_outcomes", { rows, apply: true })).toMatchObject({ added: 0 });
    expect((await call("viewer", "import_outcomes", { rows, apply: true })).error).toMatch(/role/);
    expect((await call("pm", "test_topics", { rows: [{ text: "Can't log in", topic: "Sign-in" }] })).error).toMatch(/AI/);
  });
});
