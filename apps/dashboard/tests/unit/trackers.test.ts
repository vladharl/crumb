import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, accounts, accountUsers, items, itemTickets, workspaces } from "@crumb/db";
import * as Ado from "@/lib/integrations/azure-devops";
import * as Sn from "@/lib/integrations/servicenow";
import { TrackerAuthError } from "@/lib/integrations/trackers";
import { createTrackerTicket, fetchTrackerRef, sweepTrackers, trackersConnected } from "@/lib/tracker-sync";

// Azure DevOps and ServiceNow: link and key parsing, state categories, the
// REST calls each client makes, and the 15-minute sweep moving a request when
// its ticket closes.

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const adoCfg = { org: "acme", pat: "pat-0123456789abcdefghij", project: "Fabrikam", type: "User Story" };
const snCfg = { instance: "acme", user: "admin", password: "pass", table: "rm_enhancement" };

describe("tracker refs", () => {
  it("reads Azure DevOps links and keys, only for the connected org", () => {
    expect(Ado.cleanAdoOrg("https://dev.azure.com/acme/")).toBe("acme");
    expect(Ado.cleanAdoOrg("acme.visualstudio.com")).toBe("acme");
    expect(Ado.cleanAdoOrg("not a url")).toBeNull();
    expect(Ado.parseAdoRef("https://dev.azure.com/Acme/Fabrikam/_workitems/edit/42", "acme")).toBe(42);
    expect(Ado.parseAdoRef("https://dev.azure.com/other/Fabrikam/_workitems/edit/42", "acme")).toBeNull();
    expect(Ado.parseAdoRef("AB#42", "acme")).toBe(42);
    expect(Ado.parseAdoRef("ENG-42", "acme")).toBeNull();
  });

  it("reads ServiceNow links and numbers, and finds a number's table", () => {
    const sys = "0123456789abcdef0123456789abcdef";
    expect(Sn.cleanSnInstance("https://acme.service-now.com/now/nav/ui")).toBe("acme");
    expect(Sn.parseSnRef(`https://acme.service-now.com/incident.do?sys_id=${sys}`, "acme")).toEqual({ table: "incident", sysId: sys });
    expect(Sn.parseSnRef(`https://acme.service-now.com/nav_to.do?uri=%2Fincident.do%3Fsys_id%3D${sys}`, "acme")).toEqual({ table: "incident", sysId: sys });
    expect(Sn.parseSnRef(`https://other.service-now.com/incident.do?sys_id=${sys}`, "acme")).toBeNull();
    expect(Sn.parseSnRef(`https://acme.service-now.com/now/nav/ui/classic/params/target/rm_enhancement.do%3Fsys_id%3D${sys}`, "acme")).toEqual({ table: "rm_enhancement", sysId: sys });
    expect(Sn.parseSnRef("inc0010001", "acme")).toEqual({ number: "INC0010001" });
    expect(Sn.snTableForNumber("INC0010001")).toBe("incident");
    expect(Sn.snTableForNumber("ENHC0001001")).toBe("rm_enhancement");
    expect(Sn.snTableForNumber("XYZ0001")).toBeNull();
  });

  it("maps states to categories", () => {
    expect(Ado.adoCategory("Proposed")).toBe("todo");
    expect(Ado.adoCategory("InProgress")).toBe("doing");
    expect(Ado.adoCategory("Completed")).toBe("done");
    expect(Ado.adoCategory("Removed")).toBe("canceled");
    expect(Sn.snCategory({ state: "Work in Progress", active: true })).toBe("doing");
    expect(Sn.snCategory({ state: "Closed Complete", active: false })).toBe("done");
    expect(Sn.snCategory({ state: "Closed Incomplete", active: false })).toBe("done");
    expect(Sn.snCategory({ state: "Cancelled", active: false })).toBe("canceled");
    expect(Sn.snCategory({ state: "Draft", active: true })).toBe("todo");
  });

  it("counts a broken connection as not connected", () => {
    expect(trackersConnected({ azureDevops: adoCfg, servicenow: { ...snCfg, brokenAt: "2026-12-20T00:00:00Z" } })).toEqual(["azure_devops"]);
    expect(trackersConnected(null)).toEqual([]);
  });
});

describe("tracker clients", () => {
  it("azure devops: creates a work item with a JSON patch and basic auth", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Response.json({ id: 7, fields: { "System.Title": "Export", "System.State": "New", "System.WorkItemType": "User Story", "System.TeamProject": "Fabrikam" } });
    }));
    const w = await Ado.createWorkItem(adoCfg, "Fabrikam", "User Story", "Export", "Line one\n\n<b>two</b>");
    expect(w).toMatchObject({ id: 7, key: "AB#7", state: "New", project: "Fabrikam" });
    expect(calls[0]!.url).toBe("https://dev.azure.com/acme/Fabrikam/_apis/wit/workitems/$User%20Story?api-version=7.1");
    const h = calls[0]!.init.headers as Record<string, string>;
    expect(h["content-type"]).toBe("application/json-patch+json");
    expect(Buffer.from(h.authorization!.replace("Basic ", ""), "base64").toString()).toBe(`:${adoCfg.pat}`);
    const patch = JSON.parse(String(calls[0]!.init.body));
    expect(patch[1].value).toBe("<p>Line one</p><p>&lt;b&gt;two&lt;/b&gt;</p>");
  });

  it("azure devops: a sign-in page (203) is a refused token", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>", { status: 203 })));
    await expect(Ado.listProjects(adoCfg)).rejects.toBeInstanceOf(TrackerAuthError);
  });

  it("servicenow: reads records 100 at a time and adds work notes", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      urls.push(url);
      return Response.json({ result: [] });
    }));
    const ids = Array.from({ length: 150 }, (_, i) => i.toString(16).padStart(32, "0"));
    await Sn.getRecords(snCfg, "incident", ids);
    expect(urls).toHaveLength(2);
    expect(decodeURIComponent(urls[1]!)).toContain(`sys_idIN${ids[100]}`);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 })));
    await expect(Sn.addWorkNote(snCfg, "incident", ids[0]!, "hi")).rejects.toBeInstanceOf(TrackerAuthError);
  });
});

// A tiny stand-in for both trackers, enough for create, link and the sweep.
function fakeTrackers() {
  const ado: Record<number, { state: string; title: string }> = { 42: { state: "Active", title: "Export audit log" } };
  const sn: Record<string, { number: string; state: string; active: boolean }> = {};
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const raw = (id: number) => ({ id, fields: { "System.Title": ado[id]!.title, "System.State": ado[id]!.state, "System.WorkItemType": "User Story", "System.TeamProject": "Fabrikam" } });
    if (u.hostname === "dev.azure.com") {
      if (u.pathname.endsWith("/states")) return Response.json({ value: [
        { name: "New", category: "Proposed" }, { name: "Active", category: "InProgress" }, { name: "Closed", category: "Completed" },
      ] });
      if (u.pathname === "/acme/_apis/wit/workitems") {
        return Response.json({ value: u.searchParams.get("ids")!.split(",").map(Number).filter(i => ado[i]).map(raw) });
      }
      const one = u.pathname.match(/workitems\/(\d+)$/);
      if (one) return ado[Number(one[1])] ? Response.json(raw(Number(one[1]))) : new Response("{}", { status: 404 });
    }
    if (u.hostname === "acme.service-now.com") {
      const rec = (s: string) => ({ sys_id: { value: s, display_value: s }, number: { value: sn[s]!.number, display_value: sn[s]!.number },
        short_description: { value: "t", display_value: "t" }, state: { value: "1", display_value: sn[s]!.state }, active: { value: String(sn[s]!.active), display_value: "" } });
      if (init?.method === "POST") {
        const s = randomUUID().replace(/-/g, "");
        sn[s] = { number: "ENHC0001001", state: "Draft", active: true };
        return Response.json({ result: rec(s) });
      }
      const q = u.searchParams.get("sysparm_query") ?? "";
      return Response.json({ result: Object.keys(sn).filter(s => q.includes(s)).map(rec) });
    }
    return new Response("{}", { status: 404 });
  }));
  return { ado, sn };
}

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("tracker sync", () => {
  let workspaceId = "";
  afterAll(async () => {
    if (workspaceId) await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
  });

  it("links, creates, and moves requests when their tickets close", async () => {
    const fake = fakeTrackers();
    const trackers = { azureDevops: adoCfg, servicenow: snCfg };
    const [ws] = await db.insert(workspaces).values({ slug: `trk-${randomUUID().slice(0, 8)}`, name: "Trackers", trackers }).returning();
    workspaceId = ws!.id;
    const [acct] = await db.insert(accounts).values({ workspaceId, name: "Harbor" }).returning();
    const [person] = await db.insert(accountUsers).values({ workspaceId, accountId: acct!.id, name: "Ana", initials: "AN", email: `${randomUUID()}@harbor.test` }).returning();
    const mk = async (n: number) => (await db.insert(items).values({
      workspaceId, accountId: acct!.id, submitterId: person!.id, seq: n, shortId: `FB-${n}`, title: `Request ${n}`, body: "b", type: "idea", status: "planned",
    }).returning())[0]!;
    const a = await mk(1), b = await mk(2);

    // Link an existing work item by key; create a ServiceNow enhancement.
    const linked = await fetchTrackerRef(workspaceId, trackers, "AB#42");
    expect(linked).toMatchObject({ provider: "azure_devops", key: "AB#42", uid: "acme:42", status: "Active", statusCategory: "doing" });
    expect(await fetchTrackerRef(workspaceId, trackers, "AB#9")).toBe("not_found");
    const created = await createTrackerTicket(workspaceId, trackers, "servicenow", null, "Bulk edit", "From Crumb");
    expect(created).toMatchObject({ provider: "servicenow", key: "ENHC0001001", statusCategory: "todo", project: "rm_enhancement" });
    const { linkTicket } = await import("@/lib/item-tickets");
    await linkTicket(workspaceId, a.id, linked as Exclude<typeof linked, "not_found" | null>);
    await linkTicket(workspaceId, b.id, created!);

    // Nothing moved: the sweep reads both and changes nothing.
    let r = await sweepTrackers();
    expect(r.moved).toBe(0);

    fake.ado[42]!.state = "Closed";
    const sysId = Object.keys(fake.sn)[0]!;
    fake.sn[sysId] = { ...fake.sn[sysId]!, state: "Closed Complete", active: false };
    r = await sweepTrackers();
    expect(r.moved).toBe(2);
    const rows = await db.select().from(itemTickets).where(eq(itemTickets.workspaceId, workspaceId));
    expect(rows.map(t => [t.ticketKey, t.status, t.statusCategory]).sort()).toEqual([
      ["AB#42", "Closed", "done"],
      ["ENHC0001001", "Closed Complete", "done"],
    ]);
  });

  it("marks a connection broken when the tracker refuses it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>", { status: 203 })));
    await sweepTrackers();
    const [ws] = await db.select({ trackers: workspaces.trackers }).from(workspaces).where(eq(workspaces.id, workspaceId));
    expect(ws!.trackers?.azureDevops?.brokenAt).toBeTruthy();
    expect(trackersConnected(ws!.trackers)).not.toContain("azure_devops");
  });
});
