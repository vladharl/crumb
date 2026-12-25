import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { OutgoingEmail } from "@/lib/email/provider";

// Customers, people, revenue and past requests over MCP: an import an assistant
// can run twice, and what a later connection does with it. End to end against Postgres.

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
const sent = vi.hoisted(() => [] as OutgoingEmail[]);
vi.mock("@/lib/email/stdout", () => ({
  stdoutProvider: { name: "test", send: async (m: OutgoingEmail) => { sent.push(m); return { ok: true as const, providerMessageId: null }; } },
}));

import { accountUsers, accounts, apiKeys, auditEvents, customFields, customRoles, db, initiatives, items, workspaces, workspaceUsers } from "@crumb/db";
import { newApiKey } from "@/lib/api-keys";
import { writeArr } from "@/lib/arr-sources";
import { planAssistant } from "@/lib/import/assistant";
import { seedSampleData } from "@/lib/samples";
import { POST } from "@/app/api/mcp/route";

describe("rows an assistant hands over", () => {
  it("needs a title, a customer and an id or link in the other tool", () => {
    const { plan, errors } = planAssistant("HubSpot", [
      { title: " ", id: "1", customer: "A" }, { title: "T", customer: "A" }, { title: "T", id: "2", person_email: "x@gmail.com" },
      { title: "T", id: "3", customer: "A", url: "javascript:alert(1)" }, { title: "T", id: "4", person_email: "kim@cedar.test" },
    ]);
    expect(errors.map(e => e.slice(0, 10))).toEqual(["Request 1:", "Request 2:", "Request 3:", "Request 4:"]);
    expect(plan.requests).toMatchObject([{ company: "Cedar", email: "kim@cedar.test" }]);
  });
  it("tells the same id in two tools apart", () => {
    const key = (tool: string) => planAssistant(tool, [{ title: "T", id: "7", customer: "A" }]).plan.requests[0]!.record!.key;
    expect(key("HubSpot")).toBe(key("hubspot"));
    expect(key("HubSpot")).not.toBe(key("Intercom"));
    expect(key("HubSpot")).toHaveLength(32);
  });
});

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const tag = randomUUID().slice(0, 8);
type Who = "admin" | "pm" | "noArr" | "viewer" | "reader";
const keys = {} as Record<Who, string>;
let ws = "", ada = "";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(who: Who, name: string, args: Record<string, unknown> = {}): Promise<any> {
  const res = await (await POST(new Request("http://localhost/api/mcp", {
    method: "POST", headers: { authorization: `Bearer ${keys[who]}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }))).json();
  if (res.error) return { error: res.error.message };
  return res.result.isError ? { error: res.result.content[0].text as string } : JSON.parse(res.result.content[0].text);
}
const cust = async (name: string) => (await db.select().from(accounts).where(and(eq(accounts.workspaceId, ws), eq(accounts.name, name))));

describe.skipIf(!reachable && !process.env.CI)("customers over MCP (db)", () => {
  beforeAll(async () => {
    ws = (await db.insert(workspaces).values({ slug: `mcpc-${tag}`, name: "Customers" }).returning({ id: workspaces.id }))[0]!.id;
    const [role] = await db.insert(customRoles).values({ workspaceId: ws, name: "No revenue", baseRole: "pm", deny: ["arr.view"] }).returning({ id: customRoles.id });
    const key = async (who: Who, name: string, roleName: string, customRoleId: string | null = null, more: object = {}) => {
      const [u] = await db.insert(workspaceUsers).values({ workspaceId: ws, email: `${who}-${tag}@crumb.test`, name, initials: name[0]!, role: roleName, customRoleId } as typeof workspaceUsers.$inferInsert).returning({ id: workspaceUsers.id });
      const k = newApiKey(); keys[who] = k.raw;
      await db.insert(apiKeys).values({ workspaceId: ws, createdByWorkspaceUserId: u!.id, name: who, tokenHash: k.hash, prefix: k.prefix, ...more });
      return u!.id;
    };
    ada = await key("admin", "Ada", "admin"); await key("pm", "Bo", "pm"); await key("noArr", "Cy", "pm", role!.id);
    await key("viewer", "Vi", "viewer"); await key("reader", "Re", "admin", null, { scopes: ["read"] });
    await db.insert(accounts).values([
      { workspaceId: ws, name: "Typed", arrCents: 1_000_000, arrSource: "manual" }, { workspaceId: ws, name: "Billed", arrCents: 2_000_000, arrSource: "stripe" },
      { workspaceId: ws, name: "Empty" }, { workspaceId: ws, name: "Twin" }, { workspaceId: ws, name: "Twin" },
    ]);
    await db.insert(customFields).values({ workspaceId: ws, entity: "account", label: "Region", type: "select", options: ["EU", "US"] } as typeof customFields.$inferInsert);
  });
  afterAll(async () => {
    await db.delete(items).where(eq(items.workspaceId, ws));
    await db.delete(workspaces).where(eq(workspaces.id, ws));
  });

  it("clears the samples and nothing else", async () => {
    await seedSampleData(ws, ada);
    const samples = (await db.select().from(items).where(eq(items.workspaceId, ws))).length;
    expect(samples).toBeGreaterThan(0);
    expect((await call("pm", "clear_sample_data")).error).toBeTruthy();
    expect(await call("admin", "clear_sample_data")).toEqual({ ok: true, sample_requests_removed: samples });
    expect(await cust("Typed")).toHaveLength(1);
  });

  const HUB = { crm: "hubspot", customers: [
    { name: "Acme", crm_id: "h1", arr_usd: 48000, fields: { Region: "EU" } }, { name: "Acme East", crm_id: "h2", parent: "Acme", level: "location" },
    { name: "Empty", crm_id: "h3", arr_usd: 500 }, { name: "Typed", crm_id: "h4", arr_usd: 7 }, { name: "Billed", arr_usd: 7 },
  ] };

  it("previews customers, writes them once, and leaves better revenue alone", async () => {
    const seen = await call("pm", "import_customers", HUB);
    expect(seen).toMatchObject({ applied: false, created: 2, failed: 0, revenue_kept: [{ account: "Typed", from: "typed in by hand" }, { account: "Billed", from: "from Stripe" }] });
    expect(await cust("Acme")).toHaveLength(0);

    expect(await call("pm", "import_customers", { ...HUB, apply: true })).toMatchObject({ ok: true, applied: true, created: 2, updated: 2 });
    const [acme] = await cust("Acme");
    expect(acme).toMatchObject({ arrCents: 4_800_000, arrSource: "import", externalCrmProvider: "hubspot", externalCrmId: "h1" });
    expect((await cust("Acme East"))[0]!.parentAccountId).toBe(acme!.id);
    expect((await cust("Typed"))[0]).toMatchObject({ arrCents: 1_000_000, arrSource: "manual", externalCrmId: "h4" });
    expect((await cust("Billed"))[0]).toMatchObject({ arrCents: 2_000_000, arrSource: "stripe" });

    expect(await call("pm", "import_customers", { ...HUB, apply: true })).toMatchObject({ created: 0, updated: 0, unchanged: 5 });
    // Renamed in the CRM: found by its id, so no second customer.
    expect(await call("pm", "import_customers", { crm: "hubspot", customers: [{ name: "Acme Inc", crm_id: "h1", arr_usd: 50000 }], apply: true })).toMatchObject({ created: 0, updated: 1 });
    // A connection made later takes the amount over, and an import can't take it back.
    await writeArr(ws, "stripe", new Map([[acme!.id, 5_100_000]]));
    await call("pm", "import_customers", { customers: [{ name: "Acme", arr_usd: 1 }], apply: true });
    expect((await cust("Acme"))[0]).toMatchObject({ arrCents: 5_100_000, arrSource: "stripe" });
  });

  it("names the row that is wrong", async () => {
    expect((await call("pm", "import_customers", { customers: [{ name: "A" }, { nme: "B" }] })).error).toMatch(/^customers, entry 2: name is required/);
    expect((await call("pm", "import_customers", { customers: [{ name: "A", crm_id: "1" }] })).error).toMatch(/pass crm/);
    expect((await call("pm", "import_customers", { customers: [{ name: "Empty", fields: { Region: "Mars" } }] })).errors[0].error).toMatch(/Choices: EU, US/);
  });

  it("keeps imports to the roles that may, and revenue to those who see it", async () => {
    const one = { customers: [{ name: "Zed", arr_usd: 9 }], apply: true };
    expect((await call("viewer", "import_customers", one)).error).toMatch(/role can't import/);
    expect((await call("noArr", "import_customers", one)).error).toMatch(/can't see ARR/);
    expect((await call("noArr", "update_customer", { customer: "Empty", arr_usd: 9 })).error).toMatch(/can't see ARR/);
    expect((await call("reader", "import_customers", one)).error).toBeTruthy();
    expect((await call("viewer", "import_requests", { from: "X", requests: [{ title: "T", id: "1", customer: "Zed" }], apply: true })).error).toMatch(/can't import/);
    expect(await cust("Zed")).toHaveLength(0);
    const c = await call("noArr", "get_customer", { customer: "acme" });
    expect(c).toMatchObject({ arr_usd: null, arr_from: null, arr_with_children_usd: null });
    expect(JSON.stringify(c)).not.toMatch(/51000|5100000|Stripe/);
  });

  const TICKETS = { from: "HubSpot", requests: [
    { title: "Export to Excel", body: "Please.", id: "t1", customer: "Acme", person_email: `kim-${tag}@acme.test`, person_name: "Kim", created_at: "2026-03-04", status: "planned", roadmap_item: "Exports", product_area: "Reports" },
    { title: "Export to Excel", id: "t2", customer: "Empty", roadmap_item: "exports", type: "bug", url: "https://app.hubspot.test/t2?x=1" },
  ] };

  it("brings a request in once, however often and however parallel it runs", async () => {
    expect(await call("pm", "import_requests", TICKETS)).toMatchObject({ applied: false, new_requests: 2, already_here: 0 });
    expect(await db.select().from(items).where(eq(items.workspaceId, ws))).toHaveLength(0);
    const runs = await Promise.all([1, 2, 3].map(() => call("pm", "import_requests", { ...TICKETS, apply: true })));
    expect(runs.reduce((n, r) => n + r.created, 0)).toBe(2);
    const rows = await db.select().from(items).where(eq(items.workspaceId, ws)).orderBy(items.seq);
    expect(rows).toMatchObject([{ status: "planned", type: "idea", source: "import" }, { status: "open", type: "bug", sourceUrl: "https://app.hubspot.test/t2?x=1" }]);
    expect(rows[0]!.createdAt.toISOString().slice(0, 10)).toBe("2026-03-04");
    expect(rows[0]!.productAreaId).toBeTruthy();
    expect(rows[0]!.initiativeId).toBe(rows[1]!.initiativeId);
    expect(await db.select().from(initiatives).where(eq(initiatives.workspaceId, ws))).toMatchObject([{ name: "Exports", isPublic: false }]);
    expect(await call("pm", "import_requests", TICKETS)).toMatchObject({ new_requests: 0, already_here: 2 });
    expect(sent).toHaveLength(0);
    expect((await call("pm", "import_requests", { from: "HubSpot", requests: [{ title: "No id", customer: "Acme" }] })).error).toMatch(/^Nothing was imported\. Request 1:/);
  });

  it("shows a customer and a person as their pages do", async () => {
    expect(await call("admin", "get_customer", { customer: "Acme" })).toMatchObject({ arr_usd: 51000, arr_from: "from Stripe", children: [{ name: "Acme East" }], fields: { Region: "EU" }, people: [{ name: "Kim", requests: 1 }], update_to_send: expect.stringContaining("Export to Excel") });
    // The stand-in for someone without an address never leaves.
    expect((await call("admin", "get_customer", { customer: "Empty" })).people).toMatchObject([{ email: null }]);
    expect(await call("viewer", "get_person", { email: `KIM-${tag}@acme.test` })).toMatchObject({ name: "Kim", customer: "Acme", requests: [{ title: "Export to Excel" }] });
    expect((await call("admin", "get_customer", { customer: "Twin" })).error).toMatch(/^2 customers are named "Twin"/);
  });

  it("changes one customer, and nothing when a name is wrong", async () => {
    expect((await call("pm", "update_customer", { customer: "Empty", name: "Full", parent: "Nobody" })).error).toMatch(/^No customer "Nobody"/);
    expect(await cust("Empty")).toHaveLength(1);
    expect(await call("pm", "update_customer", { customer: "Empty", name: "Full", arr_usd: 1200, parent: "Acme", fields: { region: "US" } })).toMatchObject({ ok: true, created: false, customer: "Full" });
    expect((await cust("Full"))[0]).toMatchObject({ arrCents: 120_000, arrSource: "manual", parentAccountId: (await cust("Acme"))[0]!.id });
    expect((await call("pm", "update_customer", { customer: "Acme", parent: "Full" })).error).toBeTruthy();
    expect((await call("pm", "update_customer", { customer: "New Co" })).error).toMatch(/^No customer/);
    expect(await call("pm", "update_customer", { customer: "New Co", create: true })).toMatchObject({ created: true });
    expect((await call("viewer", "update_customer", { customer: "Full", name: "X" })).error).toMatch(/can't manage/);
  });

  it("adds people, says who would move, and keeps a name it isn't given", async () => {
    const people = [{ customer: "New Co", email: `kim-${tag}@acme.test` }, { customer: "New Co", email: `ann-${tag}@new.test`, name: "Ann, \"PM\"" }, { customer: "New Co", email: "nope" }];
    expect(await call("pm", "import_people", { people })).toMatchObject({ applied: false, people_created: 1, already_here: 1, skipped_bad_rows: 1, moved: [{ from: "Acme", to: "New Co" }] });
    expect((await call("pm", "get_person", { email: `kim-${tag}@acme.test` })).customer).toBe("Acme");
    await call("pm", "import_people", { people, apply: true });
    expect(await call("pm", "get_person", { email: `kim-${tag}@acme.test` })).toMatchObject({ name: "Kim", customer: "New Co" });
    expect((await call("pm", "get_person", { email: `ann-${tag}@new.test` })).name).toBe("Ann, \"PM\"");

    expect(await call("pm", "update_person", { email: `kim-${tag}@acme.test`, customer: "Acme", language: "de" })).toMatchObject({ moved_to: "Acme" });
    await db.update(accountUsers).set({ blockedAt: new Date() }).where(eq(accountUsers.email, `kim-${tag}@acme.test`));
    expect((await call("pm", "update_person", { email: `kim-${tag}@acme.test`, unblock: true })).error).toBeTruthy();
    expect(await call("admin", "update_person", { email: `kim-${tag}@acme.test`, unblock: true })).toMatchObject({ ok: true });
    expect(await call("pm", "get_person", { email: `kim-${tag}@acme.test` })).toMatchObject({ customer: "Acme", locale: "de" });
  });

  it("lists people as the export does, and logs it", async () => {
    const l = await call("admin", "list_people", { customer: "New Co" });
    expect(l).toMatchObject({ next_after: null, people: [{ customer: "New Co", email: `ann-${tag}@new.test` }] });
    expect(await db.select().from(auditEvents).where(and(eq(auditEvents.workspaceId, ws), eq(auditEvents.action, "data.exported")))).toHaveLength(1);
  });

  it("deletes a customer without requests, with a code", async () => {
    expect((await call("pm", "prepare_customer_delete", { customer: "Acme" })).error).toMatch(/still has 1 request/);
    const d = await call("pm", "prepare_customer_delete", { customer: "New Co" });
    expect(d.open_to_confirm).toMatch(/\/settings\/account-mapping\?delete=[0-9a-f-]{36}$/);
    expect(await cust("New Co")).toHaveLength(1);
    expect((await call("viewer", "delete_customer", { customer: "New Co", code: d.code })).error).toMatch(/role/);
    expect((await call("pm", "delete_customer", { customer: "New Co", code: "0" })).error).toMatch(/Nothing happened/);
    expect((await call("pm", "delete_customer", { customer: "Acme", code: d.code })).error).toMatch(/still has 1 request/);
    expect(await call("pm", "delete_customer", { customer: "New Co", code: d.code })).toMatchObject({ ok: true, deleted: "New Co" });
    expect(await cust("New Co")).toHaveLength(0);
  });

  it("links to the page that connects a tool, and never offers Zendesk", async () => {
    expect(await call("admin", "connect_tool", { tool: "hubspot" })).toMatchObject({ connected: false, open: expect.stringMatching(/\/settings\/integrations#hubspot$/) });
    expect((await call("viewer", "connect_tool", { tool: "stripe" })).note).toMatch(/can't connect/);
    expect((await call("admin", "connect_tool", { tool: "zendesk" })).error).toMatch(/must be one of/);
    expect((await call("admin", "import_salesforce_ideas")).error).toMatch(/Connect Salesforce/);
  });
});
