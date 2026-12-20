import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import {
  db, accounts, accountUsers, crmOpportunities, crmWritebacks, customFields, items, workspaces, type Workspace,
} from "@crumb/db";
import { syncCrmAccounts } from "@/lib/integrations/crm/sync";
import { isRenewalType, resolveCrmSync, stageKind } from "@/lib/integrations/crm/config";
import { soqlString, toFieldValue, writeBackFields } from "@/lib/integrations/crm/salesforce-two-way";

// Two-way Salesforce: parent accounts, mapped fields, contacts linked by
// email (never created), opportunities folded into open / won / lost,
// renewal dates from open renewal deals, and request status written back to
// the Crumb package's object only when it changed. Runs against Postgres with
// Salesforce stubbed; skipped locally when no database answers.

vi.mock("@/lib/email", () => ({ sendIntegrationDisconnected: vi.fn(async () => {}) }));

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe("pure helpers", () => {
  it("folds stages and spots renewals", () => {
    expect(stageKind(false, false)).toBe("open");
    expect(stageKind(true, true)).toBe("won");
    expect(stageKind(true, false)).toBe("lost");
    expect(isRenewalType("Renewal")).toBe(true);
    expect(isRenewalType("Existing Customer - Renewal")).toBe(true);
    expect(isRenewalType("Existing Customer - Upgrade")).toBe(false);
    expect(isRenewalType(null)).toBe(false);
  });

  it("keeps only plain API names in the config, and writes back by default", () => {
    const c = resolveCrmSync({ renewalField: "x FROM User--", fieldMap: { a: "Segment__c", b: "1bad" } });
    expect(c).toEqual({ writeBack: true, renewalField: null, fieldMap: { a: "Segment__c" }, contactLanguageField: null });
  });

  it("escapes SOQL strings", () => {
    expect(soqlString("o'neil\\x@a.co")).toBe("'o\\'neil\\\\x@a.co'");
  });

  it("maps Salesforce values to field shapes, clearing what doesn't fit", () => {
    const sel = { id: "f", label: "Seg", type: "select" as const, options: ["SMB", "Enterprise"] };
    expect(toFieldValue(sel, "smb")).toBe("SMB");
    expect(toFieldValue(sel, "Mid")).toBeNull();
    expect(toFieldValue({ ...sel, type: "multi_select" }, "Enterprise;SMB")).toEqual(["SMB", "Enterprise"]);
    expect(toFieldValue({ ...sel, type: "date", options: [] }, "2027-02-14T00:00:00.000+0000")).toBe("2027-02-14");
    expect(toFieldValue({ ...sel, type: "number", options: [] }, 72.5)).toBe(72.5);
  });

  it("names the package's fields with its namespace", () => {
    const f = writeBackFields({ shortId: "FB-1", title: "x".repeat(90), status: "progress", type: "bug", accountExt: "001", opportunityExt: null, reach: 3 }, "crumb__", "https://app.test");
    expect(f).toMatchObject({ Name: "x".repeat(80), crumb__Status__c: "In progress", crumb__URL__c: "https://app.test/thread/FB-1", crumb__Account__c: "001", crumb__Accounts_Asking__c: 3 });
  });
});

describe.skipIf(!reachable && !process.env.CI)("two-way sync", () => {
  const created: string[] = [];
  beforeAll(() => {
    vi.stubEnv("SALESFORCE_CLIENT_ID", "sf-id");
    vi.stubEnv("SALESFORCE_CLIENT_SECRET", "sf-secret");
    vi.stubEnv("CRUMB_TIER", "self_host");
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  afterAll(async () => {
    vi.unstubAllEnvs();
    if (created.length) await db.delete(workspaces).where(inArray(workspaces.id, created));
  });

  // A small org. `pkg` says whether the Crumb package is installed.
  function org(pkg: boolean) {
    const upserts: Array<Record<string, unknown>> = [];
    const queries: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const p = url.pathname.replace(/^\/services\/data\/v[\d.]+/, "");
      if (p === "/query") {
        const q = url.searchParams.get("q")!;
        queries.push(q);
        if (/FROM Account/.test(q)) {
          return Response.json({ records: [
            { Id: "001A", Name: "Acme", ParentId: null, Segment__c: "Enterprise" },
            { Id: "001B", Name: "Acme EU", ParentId: "001A", Segment__c: "Unknown tier" },
          ] });
        }
        if (/FROM Contact/.test(q)) return Response.json({ records: [{ Id: "003P", Email: "PAT@acme.test" }] });
        if (/FROM Opportunity/.test(q)) {
          return Response.json({ records: [
            { Id: "006R", Name: "Renewal", AccountId: "001A", StageName: "Proposal", IsClosed: false, IsWon: false, Amount: 50000, CloseDate: "2099-02-01", Type: "Renewal" },
            { Id: "006W", Name: "Upsell", AccountId: "001A", StageName: "Closed Won", IsClosed: true, IsWon: true, Amount: 12000.5, CloseDate: "2026-11-01", Type: "Existing Customer - Upgrade" },
            { Id: "006L", Name: "Lost", AccountId: "001B", StageName: "Closed Lost", IsClosed: true, IsWon: false, Amount: 9000, CloseDate: "2026-10-01", Type: null },
          ] });
        }
      }
      if (p === "/sobjects") return Response.json({ sobjects: [{ name: "Account" }, ...(pkg ? [{ name: "crumb__Crumb_Request__c" }] : [])] });
      if (p.startsWith("/composite/sobjects/") && init?.method === "PATCH") {
        const { records } = JSON.parse(String(init.body)) as { records: Array<Record<string, unknown>> };
        upserts.push(...records);
        return Response.json(records.map((_, i) => ({ id: `a0X${i}`, success: true })));
      }
      return Response.json([{ errorCode: "NOT_FOUND" }], { status: 404 });
    }));
    return { upserts, queries };
  }

  async function setup(): Promise<{ ws: Workspace; segment: string }> {
    const [ws] = await db.insert(workspaces).values({
      slug: `sf2w-${randomUUID().slice(0, 8)}`, name: "SF two-way",
      salesforceAccessToken: "tok", salesforceRefreshToken: "ref", salesforceInstanceUrl: "https://acme.my.salesforce.test",
    }).returning();
    created.push(ws.id);
    const [seg] = await db.insert(customFields).values({ workspaceId: ws.id, entity: "account", label: "Segment", type: "select", options: ["SMB", "Enterprise"] }).returning();
    await db.update(workspaces).set({ crmSync: { fieldMap: { [seg.id]: "Segment__c" } } }).where(eq(workspaces.id, ws.id));
    const [acme] = await db.insert(accounts).values({ workspaceId: ws.id, name: "Acme" }).returning();
    const [pat] = await db.insert(accountUsers).values({ workspaceId: ws.id, accountId: acme.id, email: "pat@acme.test", name: "Pat", initials: "P" }).returning();
    await db.insert(items).values({ workspaceId: ws.id, accountId: acme.id, submitterId: pat.id, seq: 1, shortId: "FB-1", title: "Export", type: "idea", status: "planned" });
    const [fresh] = await db.select().from(workspaces).where(eq(workspaces.id, ws.id));
    return { ws: fresh, segment: seg.id };
  }

  it("brings deals, renewals, parents, contacts and fields in, and status out once", async () => {
    const { ws, segment } = await setup();
    const sf = org(true);

    const r = await syncCrmAccounts(ws, "salesforce");
    expect(r).toMatchObject({ ok: true, upserted: 2, twoWay: { contactsLinked: 1, opportunities: 3, renewals: 1, written: 1, writeBack: "ok" } });

    const accts = await db.select().from(accounts).where(eq(accounts.workspaceId, ws.id));
    const acme = accts.find(a => a.name === "Acme")!;
    const eu = accts.find(a => a.name === "Acme EU")!;
    expect(eu.parentAccountId).toBe(acme.id);
    expect(acme.renewalDate?.toISOString().slice(0, 10)).toBe("2099-02-01");
    expect(acme.customValues).toEqual({ [segment]: "Enterprise" });
    expect(eu.customValues).toEqual({}); // a choice Crumb doesn't have is cleared

    const opps = await db.select().from(crmOpportunities).where(eq(crmOpportunities.workspaceId, ws.id));
    expect(Object.fromEntries(opps.map(o => [o.externalId, [o.stageKind, o.amountCents, o.isRenewal]]))).toEqual({
      "006R": ["open", 5_000_000, true], "006W": ["won", 1_200_050, false], "006L": ["lost", 900_000, false],
    });
    const [pat] = await db.select().from(accountUsers).where(eq(accountUsers.workspaceId, ws.id));
    expect(pat.externalCrmId).toBe("003P");
    expect(sf.queries.some(q => /FROM Contact WHERE Email IN \('pat@acme.test'\)/.test(q))).toBe(true);

    expect(sf.upserts).toEqual([expect.objectContaining({
      crumb__Crumb_Id__c: "FB-1", Name: "Export", crumb__Status__c: "Planned", crumb__Account__c: "001A",
    })]);

    // Nothing changed: nothing is written again.
    const again = org(true);
    const [ws2] = await db.select().from(workspaces).where(eq(workspaces.id, ws.id));
    expect((await syncCrmAccounts(ws2, "salesforce")).ok).toBe(true);
    expect(again.upserts).toHaveLength(0);
    expect(await db.select().from(crmWritebacks).where(eq(crmWritebacks.workspaceId, ws.id))).toHaveLength(1);
  });

  it("writes nothing without the Crumb package", async () => {
    const { ws } = await setup();
    const sf = org(false);
    expect(await syncCrmAccounts(ws, "salesforce")).toMatchObject({ ok: true, twoWay: { writeBack: "no_package", written: 0 } });
    expect(sf.upserts).toHaveLength(0);
  });
});
