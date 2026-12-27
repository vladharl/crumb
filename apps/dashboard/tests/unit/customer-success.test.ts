import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, accounts, accountUsers, items, workspaces } from "@crumb/db";
import { buildMatchIndex } from "@/lib/account-match";
import { cleanGainsightUrl, companyToSuccess, validField } from "@/lib/integrations/gainsight";
import { pendoHost, pollRecords } from "@/lib/integrations/feedback/pendo";
import { pendoUsageByAccount } from "@/lib/integrations/feedback/pendo-usage";
import { responseRecords, validQid, validSurveyId } from "@/lib/integrations/feedback/qualtrics";
import { gainsightByAccount, pushGainsightStatus, syncGainsight } from "@/lib/success-sync";

// Gainsight (health, renewal, risk in; Timeline out), Pendo (poll answers,
// usage, NPS) and Qualtrics (survey answers). All against stand-ins: no real
// tenant was used.

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const fields = { healthField: "CurScoreId", renewalField: "RenewalDate", riskField: "Status" };

describe("gainsight", () => {
  it("only sends the key to Gainsight hosts", () => {
    expect(cleanGainsightUrl("https://acme.gainsightcloud.com/v1/ui/home")).toBe("https://acme.gainsightcloud.com");
    expect(cleanGainsightUrl("acme.gainsightcloud.com")).toBe("https://acme.gainsightcloud.com");
    expect(cleanGainsightUrl("https://evil.com/?acme.gainsightcloud.com")).toBeNull();
    expect(cleanGainsightUrl("http://acme.gainsightcloud.com")).toBeNull();
    expect(cleanGainsightUrl("https://gainsightcloud.com.evil.com")).toBeNull();
    expect(validField("Renewal_Date__gc")).toBe(true);
    expect(validField("Name; drop")).toBe(false);
  });

  it("reads numbers, lookups and dates off a company", () => {
    const at = new Date("2026-12-21T00:00:00Z");
    expect(companyToSuccess(fields, { Gsid: "g1", CurScoreId: 82, RenewalDate: "2027-03-31", Status: { Name: "At risk" } }, at)).toEqual({
      companyId: "g1", health: 82, healthLabel: "82", renewal: "2027-03-31", risk: "At risk", syncedAt: at.toISOString(),
    });
    const red = companyToSuccess(fields, { Gsid: "g2", CurScoreId: { Name: "Red" }, RenewalDate: "not a date", Status: null }, at);
    expect(red).toMatchObject({ health: null, healthLabel: "Red", renewal: null, risk: null });
  });

  it("matches companies to accounts by name, and skips ties", () => {
    const index = buildMatchIndex([{ id: "a1", name: "Harbor Health" }, { id: "a2", name: "Twin" }, { id: "a3", name: "twin" }], []);
    const m = gainsightByAccount(fields, [
      { Gsid: "g1", Name: "Harbor Health", CurScoreId: 40 },
      { Gsid: "g2", Name: "Twin", CurScoreId: 90 },
      { Name: "No id" },
    ], index);
    expect([...m.keys()]).toEqual(["a1"]);
    expect(m.get("a1")!.health).toBe(40);
  });
});

describe("pendo", () => {
  it("picks the data center host from the key", () => {
    expect(pendoHost("abc-123")).toBe("https://app.pendo.io");
    expect(pendoHost("abc-123.eu")).toBe("https://app.eu.pendo.io");
    expect(pendoHost("abc-123.jpn")).toBe("https://app.jpn.pendo.io");
    expect(pendoHost("abc-123.us1")).toBe("https://us1.app.pendo.io");
    vi.stubEnv("CRUMB_SUCCESS_TEST_ORIGIN", "http://localhost:4610");
    expect(pendoHost("abc-123.eu")).toBe("http://localhost:4610/pendo");
  });

  it("turns text poll answers into records, and skips numbers and old ones", () => {
    const recs = pollRecords([
      { visitorId: "Ana@Harbor.test", accountId: "harbor", guideId: "g", pollId: "p2", pollResponse: "Export to PDF please", browserTime: 2000 },
      { visitorId: "ana@harbor.test", accountId: "harbor", guideId: "g", pollId: "p1", pollResponse: 9, browserTime: 2000 },
      { visitorId: "ana@harbor.test", accountId: "harbor", guideId: "g", pollId: "p1", pollResponse: "7", browserTime: 2000 },
      { visitorId: "v-42", accountId: "harbor", guideId: "g", pollId: "p2", pollResponse: "Old", browserTime: 500 },
      { visitorId: "v-43", accountId: "harbor", guideId: "g", pollId: "p2", pollResponse: "  ", browserTime: 3000 },
    ], 1000);
    expect(recs).toHaveLength(1);
    expect(recs[0]).toMatchObject({ authorEmail: "ana@harbor.test", text: "Export to PDF please", externalId: "g:p2:Ana@Harbor.test:2000" });
  });

  it("sums usage per account, matched by visitor email, with NPS", () => {
    const day = 86_400_000;
    const index = buildMatchIndex([{ id: "a1", name: "Harbor" }, { id: "a2", name: "pendo-acct-9" }], [{ accountId: "a1", email: "ana@harbor.test" }]);
    const m = pendoUsageByAccount([
      { accountId: "p-harbor", visitorId: "ana@harbor.test", day: 10 * day, numEvents: 30 },
      { accountId: "p-harbor", visitorId: "bo@harbor.test", day: 12 * day, numEvents: 5 },
      { accountId: "p-harbor", visitorId: "ana@harbor.test", day: 12 * day, numEvents: 1 },
      { accountId: "pendo-acct-9", visitorId: "x", day: 3 * day, numEvents: 2 },
      { accountId: "nobody", visitorId: "y", day: 3 * day, numEvents: 2 },
    ], [
      { accountId: "p-harbor", pollResponse: 9 },
      { accountId: "p-harbor", pollResponse: "6" },
      { accountId: "p-harbor", pollResponse: 42 },
    ], index, new Date(20 * day));
    expect(m.get("a1")).toMatchObject({ visitors30d: 2, activeDays30d: 2, events30d: 36, lastVisit: new Date(12 * day).toISOString(), nps: 7.5 });
    expect(m.get("a2")).toMatchObject({ visitors30d: 1, nps: null });
    expect(m.size).toBe(2);
  });
});

describe("qualtrics", () => {
  it("checks survey and question ids", () => {
    expect(validSurveyId("SV_0abc123XYZ")).toBe(true);
    expect(validSurveyId("SV_../x")).toBe(false);
    expect(validQid("QID12")).toBe(true);
    expect(validQid("Q12")).toBe(false);
  });

  it("joins text answers, puts the score first, and skips empty responses", () => {
    const recs = responseRecords([
      { responseId: "R_2", values: { recordedDate: "2026-12-20T10:00:00Z", recipientEmail: "Ana@Harbor.test", recipientFirstName: "Ana", QID1: 4, QID3_TEXT: "Bulk edit is slow", QID2_TEXT: "Love the board" } },
      { responseId: "R_1", values: { RecordedDate: "2026-12-19T10:00:00Z", QID1: 10 } },
      { responseId: "R_3", values: { recordedDate: "2026-12-18T10:00:00Z", QID1: "8", QID2_TEXT: "More exports" } },
    ], { datacenter: "iad1", survey: "SV_0abc123", scoreQid: "QID1" });
    expect(recs.map(r => r.externalId)).toEqual(["R_3", "R_2"]);
    expect(recs[1]).toMatchObject({
      authorEmail: "ana@harbor.test", authorName: "Ana",
      text: "Score 4 of 10.\n\nLove the board\n\nBulk edit is slow",
      url: "https://iad1.qualtrics.com/responses/#/surveys/SV_0abc123",
      raw: { score: 4 },
    });
    expect(recs[0]!.text).toBe("Score 8 of 10.\n\nMore exports");
  });
});

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("gainsight sync", () => {
  let workspaceId = "";
  afterAll(async () => {
    if (workspaceId) await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
  });

  it("fills accounts, keeps the CRM renewal, writes Timeline, and stops on a refused key", async () => {
    const posted: Array<{ url: string; body: any }> = [];
    let refuse = false;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      posted.push({ url, body });
      if (refuse) return new Response("no", { status: 401 });
      if (url.endsWith("/v1/data/objects/query/Company")) {
        return Response.json({ result: true, data: [
          { Gsid: "gs-harbor", Name: "Harbor", CurScoreId: 35, RenewalDate: "2027-02-01", Status: { Name: "At risk" } },
          { Gsid: "gs-pine", Name: "Pine", CurScoreId: 88, RenewalDate: "2027-06-30", Status: "Active" },
        ] });
      }
      if (url.endsWith("/v1/ant/es/activity")) {
        return Response.json({ result: true, data: { success: Object.fromEntries(body.records.map((r: any) => [r.ExternalId, { activityId: "x" }])), failures: {} } });
      }
      return new Response("?", { status: 404 });
    }));

    const success = { gainsight: { baseUrl: "https://acme.gainsightcloud.com", key: "gs-key-0123456789abcdef", ...fields, activityType: "Update", author: "csm@acme.test" } };
    const [ws] = await db.insert(workspaces).values({ slug: `gs-${randomUUID().slice(0, 8)}`, name: "Success", success }).returning();
    workspaceId = ws!.id;
    const [harbor] = await db.insert(accounts).values({ workspaceId, name: "Harbor" }).returning();
    const [pine] = await db.insert(accounts).values({ workspaceId, name: "Pine", renewalDate: new Date("2027-01-15T00:00:00Z") }).returning();
    const [ana] = await db.insert(accountUsers).values({ workspaceId, accountId: harbor!.id, name: "Ana", initials: "AN", email: `${randomUUID()}@harbor.test` }).returning();
    const [bo] = await db.insert(accountUsers).values({ workspaceId, accountId: pine!.id, name: "Bo", initials: "BO", email: `${randomUUID()}@pine.test` }).returning();

    const r = await syncGainsight(ws!);
    expect(r).toEqual({ ok: true, companies: 2, matched: 2 });
    const [h] = await db.select().from(accounts).where(eq(accounts.id, harbor!.id));
    const [p] = await db.select().from(accounts).where(eq(accounts.id, pine!.id));
    expect(h!.success?.gainsight).toMatchObject({ companyId: "gs-harbor", health: 35, risk: "At risk", renewal: "2027-02-01" });
    expect(h!.renewalDate?.toISOString().slice(0, 10)).toBe("2027-02-01");
    expect(p!.renewalDate?.toISOString().slice(0, 10)).toBe("2027-01-15"); // the CRM's date stays
    expect(posted[0]!.body).toMatchObject({ select: ["Gsid", "Name", "CurScoreId", "RenewalDate", "Status"] });

    // A request asked by Harbor, with Pine's duplicate merged in.
    const [main] = await db.insert(items).values({ workspaceId, accountId: harbor!.id, submitterId: ana!.id, seq: 1, shortId: "FB-1", title: "Bulk edit", body: "b", type: "idea", status: "planned" }).returning();
    await db.insert(items).values({ workspaceId, accountId: pine!.id, submitterId: bo!.id, seq: 2, shortId: "FB-2", title: "Edit many", body: "b", type: "idea", status: "duplicate", mergedIntoId: main!.id });
    posted.length = 0;
    await pushGainsightStatus(workspaceId, main!.id, "progress");
    expect(posted).toHaveLength(1);
    const recs = posted[0]!.body.records as any[];
    expect(recs.map(x => x.GsCompanyId).sort()).toEqual(["gs-harbor", "gs-pine"]);
    expect(recs[0]).toMatchObject({ ContextName: "Company", TypeName: "Update", Author: "csm@acme.test", Subject: "FB-1 In progress: Bulk edit" });

    // A sync that gets no answer says since when, and the next one that works clears it.
    const answers = globalThis.fetch;
    const now = async () => (await db.select().from(workspaces).where(eq(workspaces.id, workspaceId)))[0]!;
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    expect(await syncGainsight(await now())).toEqual({ ok: false, error: "failed" });
    const since = (await now()).success?.gainsight?.failedAt;
    expect(since).toBeTruthy();
    await syncGainsight(await now());
    expect((await now()).success?.gainsight?.failedAt).toBe(since);
    vi.stubGlobal("fetch", answers);
    expect((await syncGainsight(await now())).ok).toBe(true);
    expect((await now()).success?.gainsight?.failedAt).toBeNull();

    // A refused key marks the card and stops writes.
    refuse = true;
    const [ws2] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId));
    expect(await syncGainsight(ws2!)).toEqual({ ok: false, error: "auth" });
    const [ws3] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId));
    expect(ws3!.success?.gainsight?.brokenAt).toBeTruthy();
    expect(ws3!.success?.gainsight?.key).toBe(success.gainsight.key);
    posted.length = 0;
    await pushGainsightStatus(workspaceId, main!.id, "shipped");
    expect(posted).toHaveLength(0);
  });
});
