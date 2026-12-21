import { afterAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, accounts, accountUsers, crmOpportunities, itemOpportunities, itemRecords, items, replies, workspaces, workspaceUsers } from "@crumb/db";
import { SALESFORCE_TOOLS, readRecords } from "@/lib/mcp/salesforce-tools";
import { V2_ROUTES, matchRoute } from "@/lib/api-v2";

// The Crumb app for Salesforce: requests by Account or Opportunity id, a
// subsidiary's requests on its parent, logging a request from a record (linked
// to the deal), and ARR hidden from a role that can't see it.




const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const tool = (name: string) => SALESFORCE_TOOLS.find(t => t.name === name)!;

describe("linked records", () => {
  it("keeps only well-formed objects and ids, at most 20", () => {
    expect(readRecords([
      { object: "ReturnOrder", id: "0OR000000000001AAA", label: "RO-0042" },
      { object: "Bad Object", id: "0OR000000000001AAA" },
      { object: "Case", id: "not-an-id" },
      "junk",
    ])).toEqual([{ object: "ReturnOrder", id: "0OR000000000001AAA", label: "RO-0042" }]);
    expect(readRecords(Array.from({ length: 30 }, () => ({ object: "Case", id: "500A00000000001AAA" })))).toHaveLength(20);
    expect(readRecords(null)).toEqual([]);
  });
});

describe("routes", () => {
  it("serves both tools under /api/v2/salesforce", () => {
    expect(matchRoute("GET", ["salesforce", "requests"])?.route.tool).toBe("salesforce_record_requests");
    expect(matchRoute("POST", ["salesforce", "feedback"])?.route.tool).toBe("salesforce_log_feedback");
    expect(V2_ROUTES.filter(r => r.path.startsWith("/salesforce"))).toHaveLength(2);
  });
});

describe.skipIf(!reachable && !process.env.CI)("salesforce tools", () => {
  const created: string[] = [];
  afterAll(async () => { if (created.length) await db.delete(workspaces).where(inArray(workspaces.id, created)); });

  async function setup() {
    const [ws] = await db.insert(workspaces).values({ slug: `sfapp-${randomUUID().slice(0, 8)}`, name: "SF app", salesforceInstanceUrl: "https://acme.my.salesforce.test" }).returning();
    created.push(ws.id);
    const [me] = await db.insert(workspaceUsers).values({ workspaceId: ws.id, email: "pm@vendor.test", name: "Pam", initials: "P", role: "pm" }).returning();
    const [parent] = await db.insert(accounts).values({ workspaceId: ws.id, name: "Acme", arrCents: 5_000_000, externalCrmProvider: "salesforce", externalCrmId: "001A00000000000AAQ" }).returning();
    const [child] = await db.insert(accounts).values({ workspaceId: ws.id, name: "Acme EU", externalCrmProvider: "salesforce", externalCrmId: "001B00000000000AAQ", parentAccountId: parent.id }).returning();
    const [pat] = await db.insert(accountUsers).values({ workspaceId: ws.id, accountId: child.id, email: "pat@acme.test", name: "Pat", initials: "P" }).returning();
    await db.insert(items).values({ workspaceId: ws.id, accountId: child.id, submitterId: pat.id, seq: 9999, shortId: "FB-9999", title: "EU export", type: "idea", status: "planned" });
    const [opp] = await db.insert(crmOpportunities).values({ workspaceId: ws.id, accountId: parent.id, provider: "salesforce", externalId: "006A00000000000AAQ", name: "Expansion", amountCents: 9_000_000 }).returning();
    const ctx = { workspaceId: ws.id, actorWorkspaceUserId: me.id, role: "pm", origin: "https://app.test" } as never;
    return { ws, ctx, opp };
  }

  it("lists a subsidiary's requests on the parent, by an 15- or 18-character id", async () => {
    const { ctx } = await setup();
    const r = (await tool("salesforce_record_requests").handler({ sf_account_id: "001A00000000000" }, ctx)) as { synced: boolean; requests: Array<Record<string, unknown>> };
    expect(r.synced).toBe(true);
    expect(r.requests).toEqual([expect.objectContaining({ short_id: "FB-9999", status_label: "Planned", url: "https://app.test/thread/FB-9999" })]);
    expect((await tool("salesforce_record_requests").handler({ sf_account_id: "001Z00000000000AAQ" }, ctx))).toEqual({ synced: false, requests: [] });
  });

  it("logs a request from an Opportunity and links it to the deal", async () => {
    const { ctx, opp, ws } = await setup();
    const r = (await tool("salesforce_log_feedback").handler({
      sf_account_id: "001A00000000000AAQ", sf_opportunity_id: "006A00000000000AAQ", sf_record_id: "006A00000000000AAQ",
      contact_email: "dana@acme.test", contact_name: "Dana", type: "bug", title: "SSO loop",
    }, ctx)) as { short_id: string; linked_to_opportunity: boolean };
    expect(r.linked_to_opportunity).toBe(true);
    // Short ids repeat across workspaces (other test files make FB-1 too).
    const [it] = await db.select().from(items).where(and(eq(items.workspaceId, ws.id), eq(items.shortId, r.short_id)));
    expect(it.source).toBe("salesforce");
    expect(it.sourceUrl).toBe("https://acme.my.salesforce.test/lightning/r/006A00000000000AAQ/view");
    expect(await db.select().from(itemOpportunities).where(eq(itemOpportunities.opportunityId, opp.id))).toHaveLength(1);

    const listed = (await tool("salesforce_record_requests").handler({ sf_opportunity_id: "006A00000000000AAQ" }, ctx)) as { requests: Array<{ short_id: string; linked_to_opportunity: boolean }> };
    expect(listed.requests[0]).toMatchObject({ short_id: r.short_id, linked_to_opportunity: true });
  });

  it("refuses an account the sync hasn't brought in, and a viewer", async () => {
    const { ctx } = await setup();
    const args = { sf_account_id: "001Z00000000000AAQ", contact_email: "x@y.test", type: "idea", title: "t" };
    await expect(tool("salesforce_log_feedback").handler(args, ctx)).rejects.toThrow("account_not_synced");
    await expect(tool("salesforce_log_feedback").handler(args, { ...(ctx as object), role: "viewer" } as never)).rejects.toThrow("forbidden");
  });

  it("logs from a Case with its return orders, adds a second Case to it, and lists them first on the Case", async () => {
    const { ctx } = await setup();
    const caseA = "500A00000000001AAA", caseB = "500A00000000002AAA";
    const a = (await tool("salesforce_log_feedback").handler({
      sf_account_id: "001A00000000000AAQ", sf_record_id: caseA, sf_case_number: "00001026",
      related_records: [{ object: "ReturnOrder", id: "0OR000000000001AAA", label: "RO-0042" }],
      contact_email: "dana@acme.test", type: "bug", title: "Scanner returns",
    }, ctx)) as { short_id: string; added_to_existing: boolean };
    expect(a.added_to_existing).toBe(false);
    const wsId = (ctx as { workspaceId: string }).workspaceId;
    const [it] = await db.select().from(items).where(and(eq(items.workspaceId, wsId), eq(items.shortId, a.short_id)));
    const recs = await db.select().from(itemRecords).where(eq(itemRecords.itemId, it!.id));
    expect(recs.map(r => [r.object, r.label, r.url])).toEqual(expect.arrayContaining([
      ["Case", "Case 00001026", `https://acme.my.salesforce.test/lightning/r/Case/${caseA}/view`],
      ["ReturnOrder", "RO-0042", "https://acme.my.salesforce.test/lightning/r/ReturnOrder/0OR000000000001AAA/view"],
    ]));

    const b = (await tool("salesforce_log_feedback").handler({
      sf_account_id: "001B00000000000AAQ", sf_record_id: caseB, sf_case_number: "00001027",
      contact_email: "eve@acme.test", type: "bug", title: "Same scanner issue", add_to: a.short_id,
    }, ctx)) as { short_id: string; added_to_existing: boolean };
    expect(b).toMatchObject({ short_id: a.short_id, added_to_existing: true });
    expect(await db.select().from(itemRecords).where(eq(itemRecords.itemId, it!.id))).toHaveLength(3);
    const notes = await db.select().from(replies).where(eq(replies.itemId, it!.id));
    expect(notes.some(n => n.internal && n.body.includes("Case 00001027"))).toBe(true);

    const listed = (await tool("salesforce_record_requests").handler({ sf_account_id: "001A00000000000AAQ", sf_case_id: caseB.slice(0, 15) }, ctx)) as { requests: Array<{ short_id: string; linked_to_case: boolean }> };
    expect(listed.requests[0]).toMatchObject({ short_id: a.short_id, linked_to_case: true });
    expect(listed.requests.find(r => r.short_id === "FB-9999")?.linked_to_case).toBe(false);
  });
});
