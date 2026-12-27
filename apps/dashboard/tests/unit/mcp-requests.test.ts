import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { DrizzleQueryError } from "drizzle-orm/errors";
import type { OutgoingEmail } from "@/lib/email/provider";

// What the Inbox and a request's page do, over MCP: each tool runs the page's
// own code as the key's owner. End to end against Postgres, no session cookie.

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
const sent = vi.hoisted(() => [] as OutgoingEmail[]);
vi.mock("@/lib/email/stdout", () => ({
  stdoutProvider: { name: "test", send: async (m: OutgoingEmail) => { sent.push(m); return { ok: true as const, providerMessageId: null }; } },
}));

import {
  accountUsers, accounts, agentProposals, apiKeys, customFields, customRoles, db, inboundCaptures, items, oauthClients, queues, signals, workspaces, workspaceUsers,
} from "@crumb/db";
import { newApiKey } from "@/lib/api-keys";
import { checkArgs } from "@/lib/mcp/app-session";
import { readCond } from "@/lib/mcp/request-read-tools";
import { ASSISTANT_TOOLS, toolScope } from "@/lib/mcp/tools";
import { inboxFields } from "@/app/(app)/inbox/view-query";
import { POST } from "@/app/api/mcp/route";

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const tag = randomUUID().slice(0, 8);
const ORIGINAL = ["assign_item", "create_item", "get_item", "list_accounts", "list_items", "list_roadmap", "reply_to_item", "search_items", "update_item_status"];

type Who = "admin" | "pm" | "noArr" | "viewer" | "other" | "chatgpt" | "reader" | "settings";
const keys = {} as Record<Who, string>;
let ws = "", ada = "", bo = "", cap = "", review = "";
const wsIds: string[] = [];

async function rpc(who: Who, method: string, params?: unknown) {
  const res = await POST(new Request("http://localhost/api/mcp", {
    method: "POST", headers: { authorization: `Bearer ${keys[who]}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }));
  return res.json();
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(who: Who, name: string, args: Record<string, unknown> = {}): Promise<any> {
  const res = await rpc(who, "tools/call", { name, arguments: args });
  if (res.error) return { error: res.error.message };
  const r = res.result;
  return r.isError ? { error: r.content[0].text as string } : JSON.parse(r.content[0].text);
}
const names = async (who: Who) => (await rpc(who, "tools/list")).result.tools.map((t: { name: string }) => t.name).sort();
const row = async (shortId: string) => (await db.select().from(items).where(and(eq(items.workspaceId, ws), eq(items.shortId, shortId))))[0]!;

describe.skipIf(!reachable && !process.env.CI)("requests over MCP (db)", () => {
  beforeAll(async () => {
    const [w, o] = await db.insert(workspaces).values([{ slug: `mcpr-${tag}`, name: "Requests" }, { slug: `mcpo-${tag}`, name: "Other" }]).returning({ id: workspaces.id });
    ws = w!.id; wsIds.push(ws, o!.id);
    const [role] = await db.insert(customRoles).values({ workspaceId: ws, name: "No revenue", baseRole: "pm", deny: ["arr.view"] }).returning({ id: customRoles.id });
    const mk = async (workspaceId: string, name: string, roleName: string, customRoleId: string | null = null) =>
      (await db.insert(workspaceUsers).values({ workspaceId, email: `${name.toLowerCase()}-${tag}@crumb.test`, name, initials: name[0]!, role: roleName, customRoleId } as typeof workspaceUsers.$inferInsert).returning({ id: workspaceUsers.id }))[0]!.id;
    ada = await mk(ws, "Ada", "admin"); bo = await mk(ws, "Bo", "pm");
    const cy = await mk(ws, "Cy", "pm", role!.id), vi_ = await mk(ws, "Vi", "viewer"), ot = await mk(o!.id, "Ot", "admin");
    const [gpt] = await db.insert(oauthClients).values({ name: "ChatGPT", clientId: `c-${tag}`, secretHash: "", redirectUris: ["https://chatgpt.com/connector/oauth/abc"] }).returning({ id: oauthClients.id });
    const key = async (who: Who, workspaceId: string, by: string, more: object = {}) => {
      const k = newApiKey(); keys[who] = k.raw;
      await db.insert(apiKeys).values({ workspaceId, createdByWorkspaceUserId: by, name: who, tokenHash: k.hash, prefix: k.prefix, ...more });
    };
    await key("admin", ws, ada); await key("pm", ws, bo); await key("noArr", ws, cy); await key("viewer", ws, vi_); await key("other", o!.id, ot);
    await key("chatgpt", ws, ada, { oauthClientId: gpt!.id }); await key("reader", ws, ada, { scopes: ["read"] }); await key("settings", ws, ada, { scopes: ["read", "write", "settings"] });

    const [acme, birch] = await db.insert(accounts).values([{ workspaceId: ws, name: "Acme", arrCents: 4_800_000 }, { workspaceId: ws, name: "Birch", arrCents: 9_000_000 }]).returning({ id: accounts.id });
    const people = await db.insert(accountUsers).values([
      { workspaceId: ws, accountId: acme!.id, email: `pat-${tag}@acme.test`, name: "Pat", initials: "P" },
      { workspaceId: ws, accountId: birch!.id, email: `lee-${tag}@birch.test`, name: "Lee", initials: "L" },
    ]).returning({ id: accountUsers.id });
    await db.insert(items).values(["Export to CSV", "CSV export", "Dark mode", "Slow search", "Spam offer", "Public idea"].map((title, i) => ({
      workspaceId: ws, accountId: [acme!, birch!][i % 2]!.id, submitterId: people[i % 2]!.id, seq: i + 1, shortId: `FB-${i + 1}`, title, body: `About ${title}`, type: "idea",
      createdAt: new Date(Date.now() - (i + 1) * 3_600_000), ...(i === 3 ? { aiSuggestedAssigneeId: bo } : {}), ...(i === 5 ? { portalState: "pending" } : {}),
    })));
    await db.update(workspaces).set({ nextItemSeq: 7 }).where(eq(workspaces.id, ws));
    await db.insert(queues).values({ workspaceId: ws, name: "Core", replyTargetHours: 4 });
    await db.insert(customFields).values({ workspaceId: ws, entity: "item", label: "Region", type: "select", options: ["EU", "US"] } as typeof customFields.$inferInsert);
    cap = (await db.insert(inboundCaptures).values({ workspaceId: ws, source: "email", fromEmail: "kim@cedar.test", fromName: "Kim", subject: "Need SSO", body: "We need SSO." } as typeof inboundCaptures.$inferInsert).returning({ id: inboundCaptures.id }))[0]!.id;
    review = (await db.insert(signals).values({ workspaceId: ws, kind: "app_store", externalId: `r-${tag}`, body: "Crashes on export", rating: 1, occurredAt: new Date() } as typeof signals.$inferInsert).returning({ id: signals.id }))[0]!.id;
  });

  afterAll(async () => {
    for (const id of wsIds) {
      await db.delete(items).where(eq(items.workspaceId, id));
      await db.delete(workspaces).where(eq(workspaces.id, id));
    }
    await db.delete(oauthClients).where(eq(oauthClients.clientId, `c-${tag}`));
  });

  it("offers ChatGPT only the nine tools under review, by list and by call", async () => {
    expect(await names("chatgpt")).toEqual(ORIGINAL);
    expect(await call("chatgpt", "list_inbox")).toEqual({ error: "unknown tool: list_inbox" });
    expect((await call("chatgpt", "get_item", { short_id: "FB-1" })).item.title).toBe("Export to CSV");
    expect(await names("admin")).toEqual(ASSISTANT_TOOLS.filter(t => toolScope(t.name) !== "settings").map(t => t.name).sort());
  });

  it("lists the inbox by tab, revenue and filter", async () => {
    const all = await call("admin", "list_inbox", { sort: "revenue", limit: 2 });
    expect(all).toMatchObject({ total: 6, next_offset: 2, sorted_by: "revenue" });
    expect(all.requests[0]).toMatchObject({ account: "Birch", arr_at_stake_usd: 90000, turn: "team", assignee: null });
    expect((await call("admin", "list_inbox", { sort: "revenue", offset: 4 })).next_offset).toBeNull();
    expect((await call("admin", "list_inbox", { filters: [{ field: "Customer", value: "acme" }] })).total).toBe(3);
    expect((await call("admin", "list_inbox", { filters: [{ field: "ARR", op: "min", value: 80000 }] })).total).toBe(3);
    expect((await call("admin", "list_inbox", { query: "dark" })).requests.map((r: { short_id: string }) => r.short_id)).toEqual(["FB-3"]);
    expect((await call("admin", "list_inbox", { filters: [{ field: "Color", value: "red" }] })).error).toMatch(/^No filter "Color"/);
    expect((await call("admin", "list_inbox", { tabs: "all" })).error).toMatch(/^Unknown argument "tabs"/);
  });

  it("sorts by a column and shows the picked ones", async () => {
    const r = await call("admin", "list_inbox", { sort: "ARR", columns: ["ARR", "customer", "Region", "Customers asking"], limit: 4 });
    expect(r.sorted_by).toBe("ARR");
    expect(r.requests.map((x: { account: string }) => x.account)).toEqual(["Birch", "Birch", "Birch", "Acme"]);
    expect(r.requests[0].columns).toEqual({ ARR: 90000, Customer: "Birch", Region: null, "Customers asking": 1 });
    expect(new URL(r.open_in_inbox, "https://x.test").search).toMatch(/^\?sort=arr&cols=customer\+arr\+reach\+cf\./);
    expect((await call("admin", "list_inbox", { sort: "arr", reverse: true })).requests[0].account).toBe("Acme");
    expect((await call("admin", "list_inbox")).requests[0].columns).toBeUndefined();
    expect((await call("admin", "list_inbox", { reverse: true })).error).toMatch(/^reverse goes with/);
    expect((await call("admin", "list_inbox", { sort: "Region" })).error).toMatch(/to sort by/);
    expect((await call("admin", "list_inbox", { columns: ["Color"] })).error).toMatch(/^No column "Color"/);
    expect((await call("admin", "list_workspace_options")).inbox_columns).toEqual(expect.arrayContaining(["ARR", "Region"]));
    for (const a of [{ sort: "arr" }, { columns: ["ARR"] }]) expect((await call("noArr", "list_inbox", a)).error).toMatch(/can't see ARR/);
    expect((await call("noArr", "list_workspace_options")).inbox_columns).not.toContain("ARR");
  });

  it("shows a role without ARR no amount and no revenue order", async () => {
    const l = await call("noArr", "list_inbox", { sort: "revenue" });
    expect(l.sorted_by).toBe("newest");
    expect(l.requests.every((r: { arr_at_stake_usd: unknown }) => r.arr_at_stake_usd === null)).toBe(true);
    expect((await call("noArr", "list_inbox", { filters: [{ field: "ARR", op: "min", value: 1 }] })).error).toMatch(/can't see ARR/);
    const texts = JSON.stringify([l, await call("noArr", "get_item_context", { short_id: "FB-1" }), await call("noArr", "list_workspace_options"), await call("noArr", "list_waiting_on_me")]);
    expect(texts).not.toMatch(/48000|4800000|90000|9000000|\$\d|"field":"ARR"/);
    expect((await call("admin", "get_item_context", { short_id: "FB-1" })).account).toMatchObject({ name: "Acme", arr_usd: 48000 });
  });

  it("changes many requests, and nothing at all when one name is wrong", async () => {
    const wrong = await call("pm", "update_items", { short_ids: ["FB-1", "FB-2"], type: "bug", team: "Nope" });
    expect(wrong.error).toMatch(/^No team "Nope"/);
    expect((await call("pm", "update_items", { short_ids: ["FB-1", "FB-99"], type: "bug" })).error).toMatch(/FB-99/);
    expect((await call("pm", "update_items", { short_ids: ["FB-1"], fields: { Region: "Mars" } })).error).toMatch(/Choices: EU, US/);
    expect((await row("FB-1")).type).toBe("idea");

    expect(await call("pm", "update_items", { short_ids: ["FB-1", "FB-2"], type: "bug", team: "core", assignee: "me", fields: { region: "EU" }, remind_on: "2027-03-01" })).toMatchObject({ ok: true, changed: ["FB-1", "FB-2"] });
    expect(await row("FB-2")).toMatchObject({ type: "bug", assigneeId: bo, promiseById: bo });
    const c = await call("pm", "get_item_context", { short_id: "FB-1" });
    expect(c).toMatchObject({ team: "Core", assignee: "Bo", remind_on: "2027-03-01", fields: { Region: "EU" } });
    await call("pm", "update_items", { short_ids: ["FB-1"], team: "none", assignee: "nobody", fields: { Region: null }, remind_on: "never" });
    expect(await row("FB-1")).toMatchObject({ queueId: null, assigneeId: null, promiseDueAt: null });
    expect(await call("pm", "update_items", { short_ids: ["FB-4", "FB-3"], suggested_owner: "accept" })).toMatchObject({ no_suggested_owner: ["FB-3"] });
    expect((await row("FB-4")).assigneeId).toBe(bo);
  });

  it("merges, takes it back, closes and says who still has to hear", async () => {
    expect(await call("pm", "merge_items", { short_id: "FB-2", into: "FB-1" })).toMatchObject({ ok: true, into: "FB-1" });
    expect((await call("pm", "get_item_context", { short_id: "FB-1" })).demand).toMatchObject({ arr_at_stake_usd: 138000, accounts: 2, merged_requests: 1 });
    expect(await call("pm", "unmerge_item", { short_id: "FB-2" })).toMatchObject({ ok: true, status: "open" });
    expect((await call("pm", "unmerge_item", { short_id: "FB-2" })).error).toMatch(/^not_merged: This request isn't merged/);

    expect((await call("pm", "update_statuses", { short_ids: ["FB-1", "FB-2"], status: "declined" })).error).toMatch(/^reason_required/);
    expect(await call("pm", "update_statuses", { short_ids: ["FB-1", "FB-2"], status: "shipped", decided_by: `ada-${tag}@crumb.test` })).toMatchObject({ ok: true, changed: 2, failed: 0 });
    const people = (await call("pm", "list_untold", { short_id: "FB-1" })).people;
    expect(people).toHaveLength(1);
    expect(await call("pm", "tell_customers", { short_id: "FB-1", told_by_hand: [randomUUID()] })).toMatchObject({ error: expect.stringMatching(/Nobody was told/) });
    await call("pm", "tell_customers", { short_id: "FB-1", told_by_hand: [people[0].person_id] });
    expect((await call("pm", "list_untold", { short_id: "FB-1" })).people[0].told).toBe(true);
    expect(await call("pm", "reply_and_close", { short_id: "FB-3", body: "It is live.", outcome: "shipped" })).toMatchObject({ ok: true, status: "shipped" });
    expect((await call("pm", "get_item", { short_id: "FB-3" })).replies.at(-1).body).toBe("It is live.");
  });

  it("clears the review queue", async () => {
    const q = await call("pm", "list_review_queue");
    expect(q).toMatchObject({ messages_total: 1, reviews_total: 1, posts: [{ short_id: "FB-6" }] });
    expect((await call("pm", "review_capture", { capture_id: cap, action: "create", type: "idea" })).error).toMatch(/^account is required/);
    await call("pm", "review_capture", { capture_id: cap, action: "dismiss" });
    await call("pm", "review_capture", { capture_id: cap, action: "restore" });
    const made = await call("pm", "review_capture", { capture_id: cap, action: "create", type: "idea", account: "Cedar" });
    expect(made).toMatchObject({ ok: true });
    expect(await row(made.short_id)).toMatchObject({ title: "Need SSO", body: "We need SSO.", source: "email" });
    expect((await call("pm", "review_capture", { capture_id: cap, action: "dismiss" })).error).toMatch(/already sorted/);

    expect(await call("pm", "sort_reviews", { action: "add", group: q.reviews[0].group, short_id: "FB-1" })).toMatchObject({ count: 1 });
    expect((await call("pm", "get_item_context", { short_id: "FB-1" })).reviews[0].id).toBe(review);
    expect(await call("pm", "sort_reviews", { action: "undo", ids: [review] })).toMatchObject({ count: 1 });
    expect((await call("pm", "moderate_post", { short_id: "FB-1", action: "ban" })).error).toMatch(/wasn't posted/);
    await call("pm", "moderate_post", { short_id: "FB-6", action: "approve" });
    expect((await row("FB-6")).portalState).toBe("public");
  });

  it("never answers with the database's own error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const update = db.update.bind(db);
    vi.spyOn(db, "update").mockImplementation(((t: never) => {
      if (t === items) throw new DrizzleQueryError('update "items"', []);
      return update(t);
    }) as typeof db.update);
    const r = await call("pm", "update_items", { short_ids: ["FB-1"], type: "bug" });
    expect(r.error).toMatch(/^Something went wrong/);
    vi.restoreAllMocks();
  });

  it("only prepares a delete, and only for an admin", async () => {
    expect((await call("pm", "prepare_delete", { short_ids: ["FB-5"] })).error).toMatch(/admins/);
    const r = await call("admin", "prepare_delete", { short_ids: ["fb-5"], spam: true });
    expect(r.open_to_confirm).toMatch(/\/items\/delete\?ids=FB-5&spam=1$/);
    expect(await row("FB-5")).toBeTruthy();
  });

  it("deletes what the preview showed, and only with the settings scope", async () => {
    const add = async (n: number, mergedIntoId: string | null = null) => {
      const like = await row("FB-1");
      const [p] = await db.insert(accountUsers).values({ workspaceId: ws, accountId: like.accountId, email: `gone${n}-${tag}@acme.test`, name: "Gone", initials: "G" }).returning({ id: accountUsers.id });
      return (await db.insert(items).values({ workspaceId: ws, accountId: like.accountId, submitterId: p!.id, seq: n, shortId: `FB-${n}`, title: `Gone ${n}`, body: "x", type: "idea", mergedIntoId } as typeof items.$inferInsert).returning({ id: items.id }))[0]!.id;
    };
    const first = await add(90); await add(91, first); await add(92);
    const args = { short_ids: ["FB-90"] };
    const p = await call("admin", "prepare_delete", args);
    expect(p).toMatchObject({ requests: [{ short_id: "FB-90" }], merged_requests_that_come_back: 1 });
    expect((await call("admin", "delete_requests", { ...args, code: p.code })).error).toMatch(/delete requests/);
    expect((await call("settings", "delete_requests", { short_ids: ["FB-90", "FB-1"], code: p.code })).error).toMatch(/Nothing happened/);
    expect((await call("settings", "delete_requests", { ...args, with_merged: true, code: p.code })).error).toMatch(/Nothing happened/);
    expect(await row("FB-90")).toBeTruthy();
    expect(await call("settings", "delete_requests", { ...args, code: p.code })).toEqual({ ok: true, deleted: 1, merged_requests_back: 1, people_blocked: 0 });
    expect(await row("FB-90")).toBeUndefined();
    expect(await row("FB-91")).toMatchObject({ mergedIntoId: null });

    expect((await call("settings", "prepare_delete", { short_ids: ["FB-92"], spam: true, with_merged: true })).error).toMatch(/spam/);
    const s = await call("settings", "prepare_delete", { short_ids: ["FB-91", "FB-92"], spam: true });
    expect(await call("settings", "delete_requests", { short_ids: ["FB-92", "FB-91"], spam: true, code: s.code })).toMatchObject({ deleted: 2, people_blocked: 2 });
    expect(await row("FB-1")).toBeTruthy();
  });

  it("answers the reviewer's suggestion", async () => {
    const [a, b] = [await row("FB-4"), await row("FB-5")];
    const [p] = await db.insert(agentProposals).values({ workspaceId: ws, kind: "merge", itemId: a.id, targetItemId: b.id, reason: "Same ask", key: `k-${tag}` } as unknown as typeof agentProposals.$inferInsert).returning({ id: agentProposals.id });
    expect((await call("pm", "list_waiting_on_me")).waiting.find((w: { suggestion_id: string | null }) => w.suggestion_id)).toMatchObject({ suggestion_id: p!.id, title: "Merge FB-4 into FB-5?" });
    expect(await call("pm", "decide_suggestion", { suggestion_id: p!.id, yes: true })).toEqual({ ok: true, result: "accepted" });
    expect((await row("FB-4")).mergedIntoId).toBe(b.id);
  });

  it("holds each person to their role, their key and their workspace", async () => {
    const writes: Array<[string, Record<string, unknown>]> = [
      ["update_items", { short_ids: ["FB-1"], type: "bug" }], ["update_statuses", { short_ids: ["FB-1"], status: "open" }], ["reply_and_close", { short_id: "FB-5", body: "x", outcome: "shipped" }],
      ["merge_items", { short_id: "FB-5", into: "FB-1" }], ["unmerge_item", { short_id: "FB-4" }], ["draft_reply", { short_id: "FB-1" }], ["translate_item", { short_id: "FB-1" }],
      ["tell_customers", { short_id: "FB-1", email: ["all"] }], ["review_capture", { capture_id: cap, action: "restore" }], ["sort_reviews", { action: "dismiss", ids: [review] }],
      ["moderate_post", { short_id: "FB-6", action: "hide" }], ["decide_suggestion", { suggestion_id: randomUUID(), yes: true }],
    ];
    for (const [name, args] of writes) {
      expect((await call("viewer", name, args)).error, `viewer ${name}`).toMatch(/forbidden|can't moderate/);
      expect((await call("reader", name, args)).error, `read-only key ${name}`).toMatch(/lacks the write scope/);
    }
    const theirs: Array<[string, Record<string, unknown>]> = [
      ...writes.filter(([n]) => n !== "decide_suggestion" && n !== "sort_reviews"), ["get_item_context", { short_id: "FB-1" }], ["find_duplicates", { short_id: "FB-1" }], ["list_untold", { short_id: "FB-1" }], ["prepare_delete", { short_ids: ["FB-1"] }],
    ];
    for (const [name, args] of theirs) expect((await call("other", name, args)).error, `other workspace ${name}`).toMatch(/not_found|No such message/);
    expect((await call("other", "sort_reviews", { action: "dismiss", ids: [review] })).count).toBe(0);
    expect((await call("other", "list_inbox", { tab: "all" })).total).toBe(0);
    expect((await call("other", "list_review_queue"))).toMatchObject({ messages_total: 0, reviews_total: 0, posts: [] });
    expect(JSON.stringify(await call("other", "list_workspace_options"))).not.toMatch(/Ada|Core|Region/);
  });
});

describe("what an assistant writes", () => {
  const fields = inboxFields({ people: [], customers: [{ value: "a1", label: "Acme" }], initiatives: [], lines: [], queues: [], cohorts: [], tags: [], fields: [], lanes: false, pipeline: true, severity: false });
  it("reads a filter by its label, and says what to use otherwise", () => {
    expect(readCond({ field: "status", op: "not", value: ["Won't ship"] }, fields, false)).toEqual({ f: "status", op: "not", v: ["declined"] });
    expect(readCond({ field: "Renewal", value: 30 }, fields, false)).toEqual({ f: "renewal", op: "in", v: 30 });
    expect(() => readCond({ field: "Status", value: "Nope" }, fields, false)).toThrow(/has no "Nope"/);
    expect(() => readCond({ field: "Status", op: "min", value: 1 }, fields, false)).toThrow(/takes these ops/);
    expect(() => readCond({ field: "Customer" }, fields, false)).toThrow(/needs a value/);
  });
  it("holds arguments against the schema", () => {
    const s = { properties: { ids: { type: "array", items: { type: "string" }, maxItems: 2 }, on: { type: "boolean" } }, required: ["ids"] };
    expect(() => checkArgs(s, {})).toThrow("ids is required");
    expect(() => checkArgs(s, { ids: ["a", "b", "c"] })).toThrow("at most 2");
    expect(() => checkArgs(s, { ids: [1] })).toThrow("must be a string");
    expect(() => checkArgs(s, { ids: ["a"], on: "yes" })).toThrow("must be a boolean");
    expect(() => checkArgs(s, { ids: ["a"], on: null })).not.toThrow();
  });
});
