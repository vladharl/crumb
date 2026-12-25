import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { OutgoingEmail } from "@/lib/email/provider";

// The roadmap, product map, changelog and messages to many over MCP. What
// matters most: nothing emails a crowd or drops anyone's work before a first call showed it.
// End to end against Postgres.

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
// A real provider, faked at the transport, so sends count as delivered.
const sent = vi.hoisted(() => {
  process.env.CRUMB_EMAIL_PROVIDER = "smtp";
  process.env.SMTP_HOST = "smtp.test";
  process.env.CRUMB_EMAIL_FROM = "Crumb <crumb@mail.example.com>";
  return [] as OutgoingEmail[];
});
vi.mock("@/lib/email/smtp", () => ({
  makeSmtpProvider: () => ({ name: "smtp", send: async (m: OutgoingEmail) => { sent.push(m); return { ok: true as const, providerMessageId: null }; } }),
}));

import { accountUsers, accounts, apiKeys, changelogEntries, customRoles, db, initiatives, initiativeSuggestions, items, notices, productAreas, roadmapFollows, workspaces, workspaceUsers } from "@crumb/db";
import { newApiKey } from "@/lib/api-keys";
import { noticeStart } from "@/lib/notices/core";
import { createNotice } from "@/lib/notices/db";
import { POST } from "@/app/api/mcp/route";

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const tag = randomUUID().slice(0, 8);
type Who = "admin" | "pm" | "noArr" | "viewer" | "other";
const keys = {} as Record<Who, string>;
let ws = "", ada = "";
const fb: Record<string, string> = {};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(who: Who, name: string, args: Record<string, unknown> = {}): Promise<any> {
  const res = await (await POST(new Request("http://localhost/api/mcp", {
    method: "POST", headers: { authorization: `Bearer ${keys[who]}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }))).json();
  if (res.error) return { error: res.error.message };
  return res.result.isError ? { error: res.result.content[0].text as string } : JSON.parse(res.result.content[0].text);
}
const ini = async (shortId: string) => (await db.select().from(initiatives).where(and(eq(initiatives.workspaceId, ws), eq(initiatives.shortId, shortId))))[0]!;
const req = async (shortId: string) => (await db.select().from(items).where(and(eq(items.workspaceId, ws), eq(items.shortId, shortId))))[0]!;
const map = async (who: Who = "pm") => (await call(who, "list_product_map")).themes.flatMap((t: { path: string; areas: Array<{ path: string; sub_areas: Array<{ path: string }> }> }) =>
  [t.path, ...t.areas.flatMap(a => [a.path, ...a.sub_areas.map(s => s.path)])]);

describe.skipIf(!reachable && !process.env.CI)("planning and announcing over MCP (db)", () => {
  beforeAll(async () => {
    ws = (await db.insert(workspaces).values({ slug: `mcpp-${tag}`, name: "Plans" }).returning({ id: workspaces.id }))[0]!.id;
    const far = (await db.insert(workspaces).values({ slug: `mcpq-${tag}`, name: "Other" }).returning({ id: workspaces.id }))[0]!.id;
    const [role] = await db.insert(customRoles).values({ workspaceId: ws, name: "No revenue", baseRole: "pm", deny: ["arr.view"] }).returning({ id: customRoles.id });
    const key = async (who: Who, name: string, roleName: string, workspaceId = ws, customRoleId: string | null = null) => {
      const [u] = await db.insert(workspaceUsers).values({ workspaceId, email: `${who}-${tag}@crumb.test`, name, initials: name[0]!, role: roleName, customRoleId } as typeof workspaceUsers.$inferInsert).returning({ id: workspaceUsers.id });
      const k = newApiKey(); keys[who] = k.raw;
      await db.insert(apiKeys).values({ workspaceId, createdByWorkspaceUserId: u!.id, name: who, tokenHash: k.hash, prefix: k.prefix });
      return u!.id;
    };
    ada = await key("admin", "Ada", "admin"); await key("pm", "Bo", "pm"); await key("noArr", "Cy", "pm", ws, role!.id);
    await key("viewer", "Vi", "viewer"); await key("other", "Ot", "admin", far);
    const [acme] = await db.insert(accounts).values({ workspaceId: ws, name: "Acme", arrCents: 5_000_000, arrSource: "manual" }).returning({ id: accounts.id });
    const [kim, lee] = await db.insert(accountUsers).values(["kim", "lee"].map(n => ({ workspaceId: ws, accountId: acme!.id, externalUserId: n, email: `${n}-${tag}@acme.test`, name: n, initials: n[0]! }))).returning({ id: accountUsers.id });
    let seq = 1;
    for (const [title, by] of [["Dark mode", kim!.id], ["Night theme", lee!.id], ["CSV export", kim!.id]] as const) {
      const [i] = await db.insert(items).values({ workspaceId: ws, seq, shortId: `FB-${seq}`, title, body: title, type: "idea", status: "open", accountId: acme!.id, submitterId: by, source: "widget" } as typeof items.$inferInsert).returning({ id: items.id });
      fb[`FB-${seq++}`] = i!.id;
    }
    fb.kim = kim!.id;
  });
  beforeEach(() => { sent.length = 0; });
  afterAll(async () => {
    for (const k of ["CRUMB_EMAIL_PROVIDER", "SMTP_HOST", "CRUMB_EMAIL_FROM"]) delete process.env[k];
    await db.delete(items).where(eq(items.workspaceId, ws));
    await db.delete(workspaces).where(sql`slug in (${`mcpp-${tag}`}, ${`mcpq-${tag}`})`);
  });

  it("adds a roadmap item with everything the page has", async () => {
    const args = { name: "Themes", description: "Pick a look", internal_notes: "Two sprints", owner: "me", target: "2027-Q1", confidence: "high", tracked_events: ["theme_set"], column: "now", public: true, short_ids: ["FB-1", "FB-2"] };
    for (const [wrong, says] of [[{ target: "soon" }, /target must be/], [{ owner: "x@nobody.test" }, /assignee_not_found/], [{ short_ids: ["FB-99"] }, /FB-99/], [{ color: "blue" }, /color/]] as const) {
      expect((await call("pm", "create_roadmap_item", { ...args, ...wrong })).error).toMatch(says);
    }
    expect((await call("viewer", "create_roadmap_item", { name: "No" })).error).toMatch(/role/);
    expect(await db.select().from(initiatives).where(eq(initiatives.workspaceId, ws))).toHaveLength(0);

    expect(await call("pm", "create_roadmap_item", args)).toMatchObject({ short_id: "IN-1", requests_added: 2 });
    const got = await call("pm", "get_roadmap_item", { item: "themes" });
    expect(got).toMatchObject({ short_id: "IN-1", column: "now", public: true, owner: "Bo", target: "2027-Q1", confidence: "high", tracked_events: ["theme_set"], internal_notes: "Two sprints", request_count: 2 });
    expect(got.requests.map((r: { short_id: string }) => r.short_id).sort()).toEqual(["FB-1", "FB-2"]);
    expect((await call("other", "get_roadmap_item", { item: "IN-1" })).error).toMatch(/No roadmap item/);
  });

  it("shows the revenue to who may see it, and to nobody else", async () => {
    expect((await call("pm", "list_roadmap_items", { column: "now", owner: "me" })).items).toMatchObject([{ short_id: "IN-1", open_requests: 2, customers: 1, arr_at_stake_usd: 50_000 }]);
    expect((await call("noArr", "list_roadmap_items")).items).toMatchObject([{ short_id: "IN-1", arr_at_stake_usd: null, votes_arr_usd: null }]);
    expect((await call("pm", "list_roadmap_items", { owner: "nobody" })).total).toBe(0);
  });

  it("changes only what it is given", async () => {
    expect(await call("pm", "update_roadmap_item", { item: "IN-1", target: "2027-05-10", description: "", owner: "nobody" })).toMatchObject({ ok: true });
    expect(await ini("IN-1")).toMatchObject({ name: "Themes", description: null, internalNotes: "Two sprints", targetQuarter: "2027-Q2", ownerWorkspaceUserId: null, confidence: "high" });
    expect((await call("pm", "update_roadmap_item", { item: "IN-1" })).error).toMatch(/Nothing to change/);
    expect((await call("viewer", "update_roadmap_item", { item: "IN-1", name: "X" })).error).toMatch(/role/);
  });

  it("asks before a move that emails followers", async () => {
    await call("pm", "create_roadmap_item", { name: "Exports", column: "next" });
    const { id } = await ini("IN-1");
    await db.insert(roadmapFollows).values({ workspaceId: ws, initiativeId: id, accountUserId: fb.kim! });
    expect(await call("pm", "move_roadmap_item", { item: "IN-1", column: "next" })).toMatchObject({ moved: false, would_email_followers: 1 });
    expect((await ini("IN-1")).roadmapColumn).toBe("now");
    expect((await call("pm", "move_roadmap_item", { item: "IN-1", column: "next", before: "IN-1" })).error).toMatch(/isn't in that column/);
    expect(await call("pm", "move_roadmap_item", { item: "IN-1", column: "next", before: "Exports", email_followers: true })).toMatchObject({ moved: true, followers_emailed: 1 });
    await vi.waitFor(() => expect(sent.map(m => m.to)).toEqual([`kim-${tag}@acme.test`]));
    expect((await ini("IN-1")).roadmapOrder).toBeLessThan((await ini("IN-2")).roadmapOrder);
    // Changing the order in a column is no news.
    sent.length = 0;
    expect(await call("pm", "move_roadmap_item", { item: "IN-1", column: "next" })).toMatchObject({ moved: true, followers_emailed: 0 });
    expect((await ini("IN-1")).roadmapOrder).toBeGreaterThan((await ini("IN-2")).roadmapOrder);
    expect(sent).toHaveLength(0);
  });

  it("changes the map by name and keeps the rest", async () => {
    expect((await call("pm", "update_product_map", { add: ["Billing / Invoices / PDF", "Billing / Plans", "App / Look"], owners: [{ area: "Invoices", owner: "me" }] })).map)
      .toEqual(["Billing", "Billing / Invoices", "Billing / Invoices / PDF", "Billing / Plans", "App", "App / Look"]);
    const before = await db.select().from(productAreas).where(eq(productAreas.workspaceId, ws));
    const id = (n: string) => before.find(a => a.name === n)!.id;
    expect(await call("pm", "place_requests", { short_ids: ["FB-1", "FB-2"], product_area: "App / Look" })).toMatchObject({ product_area: "App / Look" });

    expect((await call("pm", "update_product_map", { rename: [{ area: "Plans", name: "Prices" }], move: [{ area: "Invoices", under: "App" }, { area: "App", before: "Billing" }] })).map)
      .toEqual(["App", "App / Look", "App / Invoices", "App / Invoices / PDF", "Billing", "Billing / Prices"]);
    const after = await db.select().from(productAreas).where(eq(productAreas.workspaceId, ws));
    expect(after.find(a => a.name === "Prices")!.id).toBe(id("Plans"));
    expect(after.find(a => a.name === "Invoices")!.ownerWorkspaceUserId).toBeTruthy();
    expect((await req("FB-1")).productAreaId).toBe(id("Look"));

    // One wrong step saves none of them.
    for (const [args, says] of [
      [{ add: ["New"], remove: ["Look"], code: "0123456789" }, /something changed/], [{ add: ["A / B / C / D"] }, /three/],
      [{ add: ["New"], move: [{ area: "App", under: "Invoices" }] }, /inside itself/], [{ move: [{ area: "Invoices", under: "Prices" }] }, /third level/],
      [{ rename: [{ area: "Look", name: "invoices" }] }, /already a/], [{ add: ["New"], owners: [{ area: "Nope", owner: "me" }] }, /No area/], [{ move: [{ area: "Look" }] }, /under or before/],
    ] as const) expect((await call("pm", "update_product_map", args)).error).toMatch(says);
    expect(await map()).toEqual(["App", "App / Look", "App / Invoices", "App / Invoices / PDF", "Billing", "Billing / Prices"]);

    // An area with requests goes only with the code that said so.
    const look = await call("pm", "update_product_map", { add: ["New"], remove: ["Look"] });
    expect(look).toMatchObject({ saved: false, requests_that_lose_their_place: [{ area: "App / Look", requests: 2 }] });
    expect(await map()).toContain("App / Look");
    expect((await call("pm", "update_product_map", { remove: ["App"], code: look.code })).error).toMatch(/something changed/);

    expect((await call("pm", "update_product_map", { add: ["Billing / Look"], remove: ["PDF"] })).map).not.toContain("App / Invoices / PDF");
    expect((await call("pm", "place_requests", { short_ids: ["FB-3"], product_area: "Look" })).error).toMatch(/App \/ Look, Billing \/ Look/);
    expect((await call("viewer", "update_product_map", { add: ["X"] })).error).toMatch(/role/);
  });

  it("imports a map without removing anything", async () => {
    const r = await call("pm", "import_product_map", { map: "# Billing\n- Prices\n  - Coupons\n# Data\n- Exports" });
    expect(r).toMatchObject({ areas_added: 3, requests_placed_by_ai: 0 });
    expect(r.map).toEqual(["App", "App / Look", "App / Invoices", "Billing", "Billing / Prices", "Billing / Prices / Coupons", "Billing / Look", "Data", "Data / Exports"]);
    expect((await call("pm", "import_product_map", { map: JSON.stringify({ themes: [{ name: "billing", areas: [{ name: "Prices" }] }] }) })).areas_added).toBe(0);
    expect((await req("FB-1")).productAreaId).toBeTruthy();
    expect((await call("pm", "place_requests_with_ai")).error).toMatch(/AI isn't available/);
    expect(await call("pm", "scan_repo_for_map")).toMatchObject({ repos: [], connect_github: expect.stringContaining("#github") });
  });

  it("replaces a map with a code", async () => {
    const [far] = await db.insert(workspaces).values({ slug: `mcpm-${tag}`, name: "Maps" }).returning({ id: workspaces.id });
    const [u] = await db.insert(workspaceUsers).values({ workspaceId: far!.id, email: `maps-${tag}@crumb.test`, name: "Ma", initials: "M", role: "pm" }).returning({ id: workspaceUsers.id });
    const k = newApiKey(), was = keys.other;
    await db.insert(apiKeys).values({ workspaceId: far!.id, createdByWorkspaceUserId: u!.id, name: "maps", tokenHash: k.hash, prefix: k.prefix });
    keys.other = k.raw;
    await call("other", "import_product_map", { map: "# Old\n- Area\n# Two" });
    const args = { map: "# New\n# Newer", replace: true };
    const p = await call("other", "import_product_map", args);
    expect(p).toMatchObject({ saved: false, areas_that_go: 3, requests_that_lose_their_place: 0, new_themes: ["New", "Newer"] });
    expect(await map("other")).toEqual(["Old", "Old / Area", "Two"]);
    expect((await call("other", "import_product_map", { map: "# Else\n# More", replace: true, code: p.code })).error).toMatch(/something changed/);
    expect(await call("other", "import_product_map", { ...args, code: p.code })).toMatchObject({ ok: true, areas_removed: 3, areas_added: 2, map: ["New", "Newer"] });
    keys.other = was;
    await db.delete(workspaces).where(eq(workspaces.id, far!.id));
  });

  it("reads one area, with revenue only for who may see it", async () => {
    const a = await call("pm", "list_product_map", { area: "App" });
    expect(a).toMatchObject({ on_no_area: 1, open_requests: 2, arr_usd: 50_000, planned_percent: 100, roadmap_items: [{ short_id: "IN-1", arr_usd: 50_000 }] });
    expect(JSON.stringify(await call("noArr", "list_product_map", { area: "App" }))).not.toMatch(/50000|_usd":[^n]/);
    expect((await call("pm", "list_product_map", { statuses: ["nope"] })).error).toMatch(/Unknown status/);
  });

  it("answers the roadmap items Crumb suggests", async () => {
    await db.insert(initiativeSuggestions).values({ itemId: fb["FB-3"]!, initiativeId: (await ini("IN-2")).id, confidence: 0.9, reason: "Same thing" });
    expect((await call("pm", "get_roadmap_item", { item: "Exports" })).suggested_requests).toMatchObject([{ short_id: "FB-3", why: "Same thing" }]);
    expect((await call("pm", "place_requests", { short_ids: ["FB-3", "FB-1"], suggested_roadmap_item: "accept" })).error).toMatch(/FB-1/);
    expect(await call("pm", "place_requests", { short_ids: ["FB-3"], suggested_roadmap_item: "accept" })).toMatchObject({ changed: ["FB-3"] });
    expect((await req("FB-3")).initiativeId).toBe((await ini("IN-2")).id);
    await call("pm", "place_requests", { short_ids: ["FB-3"], roadmap_item: "none", product_area: "none" });
    expect(await req("FB-3")).toMatchObject({ initiativeId: null, productAreaId: null });
    expect((await call("pm", "suggest_roadmap_items", { short_ids: ["FB-3"] })).error).toMatch(/isn't set up/);
  });

  it("publishes the announcement of a ship only after it showed who gets it", async () => {
    const r = await call("pm", "update_roadmap_item", { item: "IN-1", status: "shipped" });
    expect(r.announcement).toMatchObject({ title: "Themes", published: false, emails_people: 2, open_requests: 2 });
    const id = r.announcement.entry_id;
    expect(await call("pm", "save_changelog_entry", { entry_id: id, body: "Pick a look.", version: "2.0", links: [{ url: "https://acme.test/docs" }] })).toMatchObject({ published: false });
    const p = await call("pm", "publish_changelog_entry", { entry_id: id });
    expect(p).toMatchObject({ published: false, emails_people: 2, body: "Pick a look.", open_to_publish: expect.stringMatching(new RegExp(`/changelog\\?entry=${id}$`)) });
    expect((await db.select().from(changelogEntries).where(eq(changelogEntries.id, id)))[0]).toMatchObject({ publishedAt: null, body: "Pick a look.", version: "2.0" });
    expect((await call("pm", "list_changelog", { state: "draft" })).entries).toMatchObject([{ entry_id: id, publishing: { emails_people: 2 } }]);
    expect((await call("viewer", "list_changelog")).entries[0].publishing).toBeUndefined();
    expect((await call("pm", "move_roadmap_item", { item: "IN-1", column: "later" })).error).toMatch(/shipped/);
    // A yes is for the text that was shown.
    await call("pm", "save_changelog_entry", { entry_id: id, body: "Pick another look." });
    expect((await call("pm", "publish_changelog_entry", { entry_id: id, code: p.code })).error).toMatch(/something changed/);
    expect(sent).toHaveLength(0);
    const { code } = await call("pm", "publish_changelog_entry", { entry_id: id });
    expect(await call("pm", "publish_changelog_entry", { entry_id: id, code, mark_shipped: true })).toMatchObject({ published: true, emailed: 2, marked_shipped: 2 });
    expect(sent.map(m => m.to).sort()).toEqual([`kim-${tag}@acme.test`, `lee-${tag}@acme.test`]);
    expect((await req("FB-1")).status).toBe("shipped");
  });

  it("publishes an entry that emails nobody, once, and deletes it with a code", async () => {
    expect((await call("pm", "save_changelog_entry", { body: "x" })).error).toMatch(/title/);
    expect((await call("pm", "save_changelog_entry", { title: "x", links: [{ url: "javascript:alert(1)" }] })).error).toMatch(/web address/);
    const { entry_id } = await call("pm", "save_changelog_entry", { title: "Faster pages" });
    expect((await call("other", "publish_changelog_entry", { entry_id })).error).toMatch(/No changelog entry/);
    expect((await call("viewer", "publish_changelog_entry", { entry_id })).error).toMatch(/role/);
    const draft = await call("pm", "prepare_changelog_delete", { entry_id });
    expect(await call("pm", "publish_changelog_entry", { entry_id })).toMatchObject({ published: true, emailed: 0 });
    expect((await call("pm", "publish_changelog_entry", { entry_id })).error).toMatch(/published already/);
    // The code was for a draft nobody could see.
    expect((await call("pm", "delete_changelog_entry", { entry_id, code: draft.code })).error).toMatch(/Nothing happened/);
    const d = await call("pm", "prepare_changelog_delete", { entry_id });
    expect(d).toMatchObject({ nothing_deleted_yet: true });
    expect((await call("pm", "delete_changelog_entry", { entry_id })).error).toMatch(/code is required/);
    expect((await call("pm", "delete_changelog_entry", { entry_id, code: "yes" })).error).toMatch(/Nothing happened/);
    expect((await call("viewer", "delete_changelog_entry", { entry_id, code: d.code })).error).toMatch(/role/);
    expect((await call("pm", "draft_changelog", { entry_id })).error).toMatch(/isn't set up/);
    expect(await call("pm", "delete_changelog_entry", { entry_id, code: d.code })).toEqual({ ok: true, deleted: "Faster pages" });
    expect(await db.select().from(changelogEntries).where(eq(changelogEntries.id, entry_id))).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it("counts a message to many, and sends it once with the code", async () => {
    const r = await call("pm", "prepare_mass_message", { short_id: "FB-1", status: "planned", audience: "accounts", message: "Soon & free" });
    expect(r).toMatchObject({ nothing_sent_yet: true, who_asked: 1, would_get_it: 2 });
    const q = Object.fromEntries(new URL(r.open_to_check_and_send, "http://x").searchParams);
    expect(q).toEqual({ item: "FB-1", status: "planned", audience: "accounts", channel: "email", message: "Soon & free" });
    expect(noticeStart(q)).toEqual({ status: "planned", audience: "accounts", channel: "email", message: "Soon & free" });
    expect(noticeStart({ status: "open", audience: "all", channel: ["email"], message: 1 })).toEqual({});
    expect((await call("pm", "prepare_mass_message", { short_id: "FB-1", status: "planned", channel: "braze" })).error).toMatch(/isn't set up/);
    expect((await call("viewer", "prepare_mass_message", { short_id: "FB-1", status: "planned" })).error).toMatch(/role/);
    expect(await db.select().from(notices).where(eq(notices.workspaceId, ws))).toHaveLength(0);
    const args = { short_id: "FB-1", status: "planned", audience: "accounts", message: "Soon & free", code: r.code };
    expect((await call("pm", "send_mass_message", { ...args, message: "Now" })).error).toMatch(/something changed/);
    expect((await call("viewer", "send_mass_message", args)).error).toMatch(/role/);
    expect((await call("other", "send_mass_message", args)).error).toMatch(/not_found/);
    const s = await call("pm", "send_mass_message", args);
    expect(s).toMatchObject({ ok: true, going_out_to: 2 });
    // The same call again is no second message.
    expect((await call("pm", "send_mass_message", args)).error).toMatch(/something changed/);
    expect(await db.select().from(notices).where(eq(notices.workspaceId, ws))).toHaveLength(1);
    await db.delete(notices).where(eq(notices.workspaceId, ws));
    expect(sent).toHaveLength(0);
  });

  it("stops a message, and only an admin changes how they go out", async () => {
    const n = await createNotice({ workspace: { id: ws, notices: null }, itemId: fb["FB-1"]!, toStatus: "planned", message: null, audience: "requesters", channel: "email", createdBy: ada });
    const id = n.ok ? n.notice.id : "";
    expect((await call("pm", "list_mass_messages")).messages).toMatchObject([{ message_id: id, state: "queued", people: 1 }]);
    expect((await call("other", "update_mass_messages", { stop: id })).error).toMatch(/No message/);
    expect((await call("pm", "update_mass_messages", { stop: id, per_minute: 60 })).error).toMatch(/admins/);
    expect(await call("pm", "update_mass_messages", { stop: id })).toMatchObject({ stopped: id });
    expect((await call("pm", "update_mass_messages", { stop: id })).error).toMatch(/No message/);
    expect(await call("admin", "update_mass_messages", { per_minute: 60 })).toMatchObject({ per_minute: 60 });
    expect((await call("pm", "list_mass_messages")).per_minute).toBe(60);
  });
});
