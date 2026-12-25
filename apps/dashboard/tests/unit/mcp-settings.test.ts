import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";

// The workspace's settings over MCP, end to end against Postgres. What matters
// most: only a connection an admin gave settings access changes them, and no
// assistant deletes values customers' requests hold.

const h = vi.hoisted(() => ({ sent: [] as string[], support: true }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/entitlements", async (orig) => ({ ...(await orig<object>()), hasFeature: () => true }));
vi.mock("@/lib/email", async (orig) => ({
  ...(await orig<object>()), supportContactEnabled: () => h.support, supportContactAddress: () => "help@crumb.test",
  sendSupportRequest: async (m: { subject: string }) => { h.sent.push(m.subject); return { ok: true }; },
}));
// No DNS and no Cloudflare from a test.
vi.mock("@/lib/custom-domain", async (orig) => ({ ...(await orig<object>()), checkDomain: async () => null, cfDelete: async () => {} }));

import { accountUsers, accounts, apiKeys, db, items, productAreas, roadmapViews, workspaces, workspaceUsers } from "@crumb/db";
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
const part = async (who: Who, name: string) => (await call(who, "get_settings", { parts: [name] }))[name];
const now = async () => (await db.select().from(workspaces).where(eq(workspaces.id, ws)))[0]!;

describe.skipIf(!reachable && !process.env.CI)("settings over MCP (db)", () => {
  beforeAll(async () => {
    ws = (await db.insert(workspaces).values({ slug: `mcps-${tag}`, name: "Settings" }).returning({ id: workspaces.id }))[0]!.id;
    const far = (await db.insert(workspaces).values({ slug: `mcpt-${tag}`, name: "Other" }).returning({ id: workspaces.id }))[0]!.id;
    // "writer" is the same admin through a connection without settings access.
    const all = ["read", "write", "admin", "settings"], users: Record<string, string> = {};
    for (const [who, role, workspaceId, scopes] of [["admin", "admin", ws, all], ["pm", "pm", ws, all], ["viewer", "viewer", ws, all], ["other", "admin", far, all], ["writer", "admin", ws, ["read", "write", "admin"]]] as const) {
      const as = who === "writer" ? "admin" : who;
      users[as] ??= (await db.insert(workspaceUsers).values({ workspaceId, email: mail(as), name: as, initials: "U", role }).returning({ id: workspaceUsers.id }))[0]!.id;
      const k = newApiKey(); keys[who] = k.raw;
      await db.insert(apiKeys).values({ workspaceId, createdByWorkspaceUserId: users[as]!, name: who, tokenHash: k.hash, prefix: k.prefix, scopes: [...scopes] });
    }
    await db.insert(productAreas).values(["Mobile", "Billing"].map(name => ({ workspaceId: ws, name })));
    const [acme] = await db.insert(accounts).values({ workspaceId: ws, name: "Acme" }).returning({ id: accounts.id });
    const [kim] = await db.insert(accountUsers).values({ workspaceId: ws, accountId: acme!.id, email: `kim-${tag}@acme.test`, name: "Kim", initials: "K" }).returning({ id: accountUsers.id });
    await db.insert(items).values({ workspaceId: ws, seq: 1, shortId: "FB-1", title: "One", body: "x", type: "bug", status: "open", accountId: acme!.id, submitterId: kim!.id } as typeof items.$inferInsert);
  });
  afterAll(async () => {
    await db.delete(items).where(eq(items.workspaceId, ws));
    await db.delete(workspaces).where(sql`slug in (${`mcps-${tag}`}, ${`mcpt-${tag}`})`);
  });

  it("changes settings only for an admin whose connection may", async () => {
    const tools = async (who: Who) => (await rpc(who, "tools/list")).result.tools.map((t: { name: string }) => t.name);
    expect(await tools("admin")).toContain("update_workspace");
    expect(await tools("writer")).not.toContain("update_workspace");
    expect(await tools("writer")).toContain("save_rule");
    expect((await call("writer", "update_workspace", { name: "X" })).error).toMatch(/Connect Crumb again/);
    for (const [name, args] of [["update_workspace", { name: "X" }], ["set_custom_domain", { domain: "a.example.com" }], ["create_roadmap_link", { name: "X" }], ["revoke_roadmap_link", { link: "X" }], ["update_ideas_portal", { on: true }], ["update_chat_assistant", { on: true }], ["save_field", { name: "X", on: "request", type: "text" }], ["delete_field", { field: "X" }], ["save_product", { name: "X" }], ["delete_product", { product: "X" }], ["set_scoring", { score: "rice" }]] as const) {
      expect((await call("pm", name, args)).error, name).toMatch(/Only workspace admins/);
    }
    expect((await now()).name).toBe("Settings");
    expect(await call("admin", "get_settings", { parts: ["workspace"] })).toMatchObject({ can_change: true });
    expect(await call("writer", "get_settings", { parts: ["workspace"] })).toMatchObject({ can_change: false, why_not: expect.stringContaining("Connect Crumb again") });
    expect(Object.keys(await call("viewer", "get_settings"))).toEqual(expect.arrayContaining(["workspace", "public_pages", "ideas_portal", "chat_assistant", "fields", "products", "scoring", "notifications"]));
  });

  it("changes the workspace, and nothing when a value is wrong", async () => {
    expect((await call("admin", "update_workspace", { launcher_color: "red", public_pages: true })).error).toMatch(/hex/);
    expect((await now()).publicPagesEnabled).toBe(false);
    expect((await call("admin", "update_workspace")).error).toMatch(/Say what/);
    const r = await call("admin", "update_workspace", { name: "Acme HQ", launcher_color: "#112233", launcher_shown: false, product_url: "https://acme.test", customer_language: "de", public_pages: true, customer_digest: "monthly", email_customers_from_other_sources: true });
    expect(r).toMatchObject({ ok: true, public_pages: true, workspace: { name: "Acme HQ", launcher_color: "#112233", launcher_shown: false, customer_language: "de", customer_digest: "monthly", email_customers_from_other_sources: true } });
    expect(await call("admin", "update_workspace", { product_url: "none", digest_only_with_news: true })).toMatchObject({ workspace: { product_url: null, customer_digest: "monthly", digest_only_with_news: true, name: "Acme HQ" } });
    expect((await call("admin", "update_workspace", { customer_digest: "off" })).workspace.customer_digest).toBe("off");
  });

  it("sets a domain and shares a private roadmap", async () => {
    expect((await call("admin", "set_custom_domain")).error).toMatch(/No domain/);
    const d = await call("admin", "set_custom_domain", { domain: `feedback-${tag}.example.com` });
    expect(d.custom_domain).toMatchObject({ status: "pending", dns_records_to_add: expect.arrayContaining([expect.objectContaining({ type: "TXT", name: `_crumb.feedback-${tag}.example.com` })]) });
    // Asking for the same one again keeps the records a person may have added.
    expect((await call("admin", "set_custom_domain", { domain: `feedback-${tag}.example.com` })).custom_domain.dns_records_to_add).toEqual(d.custom_domain.dns_records_to_add);
    expect((await part("viewer", "public_pages")).custom_domain).not.toHaveProperty("dns_records_to_add");
    expect(await call("admin", "set_custom_domain", { domain: "none" })).toMatchObject({ custom_domain: null });

    const l = await call("admin", "create_roadmap_link", { name: "Board", customer: "Acme", show_unpublished: true });
    expect(l.url).toMatch(/\/r\/[\w-]{20,}$/);
    expect((await part("admin", "public_pages")).private_roadmap_links).toMatchObject([{ name: "Board", customer: "Acme", shows_unpublished: true, url: l.url }]);
    expect((await part("pm", "public_pages")).private_roadmap_links).toBeNull();
    expect(await call("admin", "revoke_roadmap_link", { link: "board" })).toEqual({ ok: true, revoked: "Board" });
    expect((await db.select().from(roadmapViews).where(eq(roadmapViews.workspaceId, ws)))[0]!.revokedAt).not.toBeNull();
  });

  it("changes the ideas page and the chat assistant, only what is named", async () => {
    expect(await call("admin", "update_ideas_portal", { on: true, boards: ["mobile"], customers_with_a_private_board: ["Acme"] })).toMatchObject({ on: true, hold_for_approval: "all", boards: ["Mobile"], customers_with_a_private_board: ["Acme"] });
    expect(await call("admin", "update_ideas_portal", { hold_for_approval: "flagged" })).toMatchObject({ on: true, boards: ["Mobile"], customers_with_a_private_board: ["Acme"] });
    expect((await call("admin", "update_ideas_portal", { boards: ["Nope"] })).error).toMatch(/There are: /);

    expect(await call("admin", "update_chat_assistant", { on: true, greeting: "Hello", safety_emails: [mail("admin")], sales_contact: "sales@acme.test", conversations_a_day: 5 })).toMatchObject({ on: true, greeting: "Hello", conversations_a_day: 5, sales_contact: "sales@acme.test" });
    expect(await call("admin", "update_chat_assistant", { sales_contact: "none" })).toMatchObject({ on: true, greeting: "Hello", safety_emails: [mail("admin")], sales_contact: null });
    expect((await call("admin", "update_chat_assistant", { safety_emails: ["nope"] })).error).toMatch(/isn't an email/);
    expect((await call("admin", "update_chat_assistant", { support_contact: "http://x.test" })).error).toMatch(/https/);
    expect((await call("admin", "update_chat_assistant", { conversations_a_day: 0 })).error).toMatch(/goes from 1/);
  });

  it("keeps values customers' requests hold", async () => {
    expect((await call("admin", "save_field", { name: "Team" })).error).toMatch(/needs on/);
    for (const [name, type, more] of [["Region", "select", { choices: ["EU", "US"] }], ["Effort", "number", {}], ["Tier", "multi_select", { choices: ["A", "B"], position: 1 }]] as const) {
      expect(await call("admin", "save_field", { name, on: "request", type, ...more })).toMatchObject({ ok: true, field: { name, type } });
    }
    const { fields } = await part("viewer", "fields");
    expect(fields.map((f: { name: string }) => f.name)).toEqual(["Tier", "Region", "Effort"]);
    const id = (n: string) => fields.find((f: { name: string }) => f.name === n).field_id as string;
    await db.update(items).set({ customValues: { [id("Region")]: "EU", [id("Tier")]: ["A"] } }).where(eq(items.workspaceId, ws));

    expect(await call("admin", "save_field", { field: "Region", choices: ["US", "Asia"] })).toMatchObject({ ok: false, in_use: 1 });
    expect(await call("admin", "save_field", { field: "Tier", choices: ["B"] })).toMatchObject({ ok: false, in_use: 1 });
    expect(await call("admin", "save_field", { field: "Region", name: "Area", choices: ["EU", "Asia"] })).toMatchObject({ ok: true, field: { name: "Area", choices: ["EU", "Asia"] } });
    expect((await call("admin", "save_field", { field: "Area", type: "text" })).error).toMatch(/can't change/);
    expect(await call("admin", "delete_field", { field: "Area" })).toMatchObject({ ok: false, in_use: 1 });
    expect((await db.select().from(items).where(eq(items.workspaceId, ws)))[0]!.customValues).toEqual({ [id("Region")]: "EU", [id("Tier")]: ["A"] });
    expect((await call("other", "delete_field", { field: id("Effort") })).error).toMatch(/none yet/);

    // A formula can read the number field while it is there.
    expect((await call("admin", "set_scoring", { score: "custom", name: "Fit", formula: "reach / [Nope]" })).error).toMatch(/Nope/);
    expect(await call("admin", "set_scoring", { score: "custom", name: "Fit", formula: "reach / fallback([Effort], 1)" })).toMatchObject({ score: "custom", name: "Fit" });
    expect(await call("admin", "set_scoring", { score: "custom", name: "Value" })).toMatchObject({ name: "Value", formula: "reach / fallback([Effort], 1)" });
    expect((await call("admin", "set_scoring", { score: "rice", name: "X" })).error).toMatch(/custom/);
    expect(await call("admin", "set_scoring", { score: "revenue_priority" })).toMatchObject({ score: "revenue_priority", formula: null });
    expect(await call("admin", "delete_field", { field: "Effort" })).toEqual({ ok: true, deleted: "Effort", values_deleted: 0 });
    // After a yes to the number, the values go with it.
    expect(await call("admin", "save_field", { field: "Area", choices: ["US"], delete_values: true })).toMatchObject({ ok: true, field: { choices: ["US"] } });
    expect(await call("admin", "delete_field", { field: "Tier" })).toMatchObject({ ok: false, in_use: 1 });
    expect(await call("admin", "delete_field", { field: "Tier", delete_values: true })).toEqual({ ok: true, deleted: "Tier", values_deleted: 1 });
  });

  it("groups areas into products", async () => {
    expect(await call("admin", "save_product", { name: "App", areas: ["Mobile"], owner: "me" })).toMatchObject({ products: [{ name: "App", owner: mail("admin"), areas: ["Mobile"] }], areas_in_no_product: ["Billing"] });
    expect(await call("admin", "save_product", { product: "App", name: "Apps" })).toMatchObject({ products: [{ name: "Apps", owner: mail("admin"), areas: ["Mobile"] }] });
    expect(await call("admin", "save_product", { name: "Money", areas: ["Billing", "Mobile"] })).toMatchObject({ products: [{ name: "Apps", areas: [] }, { name: "Money" }] });
    expect(await call("admin", "delete_product", { product: "Money" })).toEqual({ ok: true, deleted: "Money" });
    expect(await db.$count(productAreas, and(eq(productAreas.workspaceId, ws)))).toBe(2);
  });

  it("changes only your own notifications, and writes to support in your name", async () => {
    expect(await part("viewer", "notifications")).toMatchObject({ whose: mail("viewer"), send_by: "email", digest: "daily", new_request: false });
    expect(await call("viewer", "set_my_notifications", { digest: "weekly", mention: false, mark_all_read: true })).toMatchObject({ digest: "weekly", mention: false, customer_reply: true, new_request: false });
    expect(await part("writer", "notifications")).toMatchObject({ digest: "daily", mention: true });
    expect(await call("viewer", "contact_crumb", { subject: "Hi", message: "Help" })).toEqual({ ok: true, answer_goes_to: mail("viewer") });
    expect(h.sent).toEqual(["Hi"]);
    h.support = false;
    expect((await call("viewer", "contact_crumb", { subject: "Hi", message: "Help" })).error).toMatch(/no support address/);
  });
});
