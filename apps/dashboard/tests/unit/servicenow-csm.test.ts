import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db, accounts, accountUsers, inboundCaptures, items, itemTickets, workspaces, type Workspace } from "@crumb/db";
import * as Sn from "@/lib/integrations/servicenow";
import { caseRecord, sinceFor, snTime, syncCsm } from "@/lib/integrations/servicenow-csm";
import { CSM_PROJECT } from "@/lib/integrations/servicenow-link";
import { linkCaptureSource } from "@/lib/capture-links";
import { sweepTrackers } from "@/lib/tracker-sync";
import { pushTicketStatus } from "@/lib/ticket-sync";

// ServiceNow CSM: customer cases that match the admin's query come in through
// the Autopilot gate, a case that becomes feedback gets a work note, and the
// case link never moves the request or carries evidence.

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const snCfg = { instance: "acme", user: "admin", password: "pass", table: "rm_enhancement" };
const sys = (n: number) => n.toString(16).padStart(32, "0");
const dvv = (v: string) => ({ value: v, display_value: v });

type FakeCase = { number: string; title: string; description: string; state: string; active: boolean; updated: string; email: string; account: string };

// A stand-in ServiceNow: the case table (list, one record), work notes.
function fakeSn(cases: Record<string, FakeCase>) {
  const urls: string[] = [];
  const notes: Array<{ sysId: string; text: string }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    urls.push(url);
    const u = new URL(url);
    const one = u.pathname.match(/\/api\/now\/table\/(\w+)\/(\w+)$/);
    if (init?.method === "PATCH" && one) {
      notes.push({ sysId: one[2]!, text: JSON.parse(String(init.body)).work_notes });
      return Response.json({ result: { sys_id: dvv(one[2]!) } });
    }
    const rec = (s: string) => ({
      sys_id: dvv(s), number: dvv(cases[s]!.number), short_description: dvv(cases[s]!.title), description: dvv(cases[s]!.description),
      state: { value: "1", display_value: cases[s]!.state }, active: { value: String(cases[s]!.active), display_value: "" },
      sys_updated_on: { value: cases[s]!.updated, display_value: "12/21/2026 01:00:00 AM" },
      "contact.email": dvv(cases[s]!.email), "contact.name": dvv("Ana Ruiz"), "account.name": dvv(cases[s]!.account),
    });
    const q = u.searchParams.get("sysparm_query") ?? "";
    const since = q.match(/sys_updated_on>([\d-]+ [\d:]+)/)?.[1] ?? "";
    const ids = Object.keys(cases).filter(s => q.includes(s) || (!q.includes("sys_id") && cases[s]!.updated > since));
    return Response.json({ result: ids.map(rec) });
  }));
  return { urls, notes };
}

describe("servicenow cases", () => {
  it("reaches back 14 hours past the cursor, in ServiceNow's date format", () => {
    expect(snTime(new Date("2026-12-21T05:06:07.890Z"))).toBe("2026-12-21 05:06:07");
    expect(sinceFor("2026-12-21 20:00:00")).toBe("2026-12-21 06:00:00");
    expect(sinceFor(null, new Date("2026-12-21T14:00:00Z"))).toBe("2026-12-21 00:00:00");
  });

  it("reads cases with the admin's query, oldest change first", async () => {
    const { urls } = fakeSn({});
    await Sn.listCases(snCfg, "active=true^priority<=2", "2026-12-20 00:00:00", 100);
    const u = new URL(urls[0]!);
    expect(u.pathname).toBe("/api/now/table/sn_customerservice_case");
    expect(u.searchParams.get("sysparm_query")).toBe("active=true^priority<=2^sys_updated_on>2026-12-20 00:00:00^ORDERBYsys_updated_on");
    expect(u.searchParams.get("sysparm_offset")).toBe("100");
    expect(u.searchParams.get("sysparm_fields")).toContain("contact.email");
  });

  it("turns a case into a feedback record", () => {
    const rec = caseRecord({
      sysId: sys(1), number: "CS0001001", title: "Export to CSV", description: "We need it weekly", state: "New",
      contactEmail: "ana@harbor.test", contactName: "Ana Ruiz", account: "Harbor", updatedOn: "2026-12-21 01:00:00",
      url: `https://acme.service-now.com/sn_customerservice_case.do?sys_id=${sys(1)}`,
    });
    expect(rec).toMatchObject({
      externalId: sys(1), authorEmail: "ana@harbor.test", subject: "Export to CSV", text: "Export to CSV\n\nWe need it weekly",
      accountName: "Harbor", raw: { number: "CS0001001", table: "sn_customerservice_case", sysId: sys(1), state: "New" },
    });
    expect(rec.occurredAt?.toISOString()).toBe("2026-12-21T01:00:00.000Z");
  });
});

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("servicenow case sync", () => {
  let workspaceId = "";
  afterAll(async () => {
    if (workspaceId) await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
  });

  it("files matching cases, links them, writes status back, and leaves the request alone when the case closes", async () => {
    // Self-host style: no AI, so every case is held for review.
    vi.stubEnv("CRUMB_TIER", "");
    const cases: Record<string, FakeCase> = {
      [sys(1)]: { number: "CS0001001", title: "Export to CSV", description: "Weekly, please", state: "New", active: true, updated: "2026-12-21 01:00:00", email: "ana@harbor.test", account: "Harbor" },
      [sys(2)]: { number: "CS0001002", title: "", description: "", state: "New", active: true, updated: "2026-12-21 02:00:00", email: "ana@harbor.test", account: "Harbor" },
    };
    const fake = fakeSn(cases);
    const trackers = { servicenow: { ...snCfg, csm: { on: true, query: "active=true", cursor: "2026-12-20 12:00:00" } } };
    const [ws] = await db.insert(workspaces).values({ slug: `csm-${randomUUID().slice(0, 8)}`, name: "Cases", planId: "enterprise", trackers }).returning();
    workspaceId = ws!.id;

    let r = await syncCsm(ws as Workspace);
    expect(r).toMatchObject({ read: 2, held: 1, skipped: 1 });
    let [row] = await db.select({ trackers: workspaces.trackers }).from(workspaces).where(eq(workspaces.id, workspaceId));
    expect(row!.trackers?.servicenow?.csm).toMatchObject({ on: true, query: "active=true", cursor: "2026-12-21 02:00:00", filed: 1 });
    expect(row!.trackers?.servicenow?.csm?.lastAt).toBeTruthy();

    // The next run reads the same cases again (14h overlap) and keeps none twice.
    r = await syncCsm({ ...ws!, trackers: row!.trackers } as Workspace);
    expect(r.held).toBe(0);
    const caps = await db.select().from(inboundCaptures).where(and(eq(inboundCaptures.workspaceId, workspaceId), eq(inboundCaptures.source, "servicenow")));
    expect(caps).toHaveLength(1);

    // Someone accepts the held case: it links and gets a work note.
    const [acct] = await db.insert(accounts).values({ workspaceId, name: "Harbor" }).returning();
    const [person] = await db.insert(accountUsers).values({ workspaceId, accountId: acct!.id, name: "Ana", initials: "AN", email: `${randomUUID()}@harbor.test` }).returning();
    const [item] = await db.insert(items).values({
      workspaceId, accountId: acct!.id, submitterId: person!.id, seq: 7, shortId: "FB-7", title: "Export to CSV", body: "b", type: "idea", status: "planned",
    }).returning();
    await linkCaptureSource(workspaceId, "servicenow", item!.id, caps[0]!.externalId, caps[0]!.rawMeta);
    const [link] = await db.select().from(itemTickets).where(eq(itemTickets.itemId, item!.id));
    expect(link).toMatchObject({ provider: "servicenow", ticketKey: "CS0001001", ticketUid: `acme:sn_customerservice_case:${sys(1)}`, project: CSM_PROJECT });
    expect(fake.notes).toEqual([{ sysId: sys(1), text: "Crumb: filed as feedback FB-7. Status updates will be noted here." }]);

    // A status change notes the case, even with ticket status push off.
    await pushTicketStatus(workspaceId, item!.id, "progress");
    expect(fake.notes[1]).toEqual({ sysId: sys(1), text: "Crumb: the feedback is now In progress." });

    // The case closes: the sweep must not mark the request shipped.
    cases[sys(1)] = { ...cases[sys(1)]!, state: "Closed", active: false };
    [row] = await db.select({ trackers: workspaces.trackers }).from(workspaces).where(eq(workspaces.id, workspaceId));
    await sweepTrackers();
    const [after] = await db.select({ status: items.status }).from(items).where(eq(items.id, item!.id));
    expect(after!.status).toBe("planned");
    const [linkAfter] = await db.select().from(itemTickets).where(eq(itemTickets.itemId, item!.id));
    expect(linkAfter!.statusCategory).toBe(link!.statusCategory);
  });
});
