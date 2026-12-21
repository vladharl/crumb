import { afterAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, accounts, accountUsers, initiatives, items, workspaces } from "@crumb/db";
import { fetchAha, fetchCanny, fetchSalesforceIdeas, planIdeas, type Idea } from "@/lib/import/ideas";
import { previewPlan, writeImportPlan } from "@/lib/import/write-plan";

// Aha!, Canny and Experience Cloud ideas: one idea becomes an initiative, and
// its author and each voter a request under their company.

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

const idea = (over: Partial<Idea> = {}): Idea => ({
  id: "i1", title: "Dark mode", body: "<p>Please</p>", status: "planned", url: "https://acme.canny.io/p/dark-mode",
  area: "Mobile", createdAt: "2026-01-02T00:00:00Z",
  author: { id: "u1", email: "Ana@Southbeam.io", name: "Ana", company: "Southbeam" },
  votes: [
    { id: "u2", email: "bo@pine.dev", name: "Bo", company: null },
    { id: "u3", email: "cy@gmail.com", name: "Cy" },
    { id: "u4", email: null, name: "Proxy vote", company: "Harbor Foods" },
    { id: "u1", email: "ana@southbeam.io", name: "Ana again" },
  ],
  ...over,
});

describe("planIdeas", () => {
  it("makes an initiative per idea and a request per distinct person", () => {
    const plan = planIdeas("canny", [idea()]);
    expect(plan.areas).toEqual([{ key: "a:0", name: "Mobile", parentKey: null }]);
    expect(plan.initiatives).toEqual([{ featureId: "canny:i1", name: "Dark mode", description: "Please", status: "open", areaKey: "a:0" }]);
    expect(plan.requests.map(r => [r.email, r.company])).toEqual([
      ["ana@southbeam.io", "Southbeam"],
      ["bo@pine.dev", "Pine"],
      ["cy@gmail.com", "Canny voters"],
      ["canny+harbor-foods@import.invalid", "Harbor Foods"],
    ]);
    expect(plan.requests.every(r => r.featureId === "canny:i1" && r.status === "planned")).toBe(true);
    expect(plan.requests[0]!.body).toBe("Please\n\nPosted in Canny.");
    expect(plan.requests[1]!.url).toBe("https://acme.canny.io/p/dark-mode#vote-u2");
    expect(new Set(plan.requests.map(r => r.url)).size).toBe(4);
  });

  it("maps statuses, skips nameless ideas and drops non-https links", () => {
    const plan = planIdeas("aha", [
      idea({ id: "a", status: "Shipped", url: "javascript:alert(1)" }),
      idea({ id: "b", title: "", body: "" }),
    ]);
    expect(plan.initiatives[0]!.status).toBe("shipped");
    expect(plan.requests[0]!.status).toBe("shipped");
    expect(plan.requests[0]!.url).toBeNull();
    expect(plan.skipped.noTitle).toBe(1);
  });
});

describe("fetchers", () => {
  const real = globalThis.fetch;
  afterAll(() => { globalThis.fetch = real; });

  it("reads Canny boards, posts and votes with skip pages", async () => {
    const calls: string[] = [];
    globalThis.fetch = vi.fn(async (url: string, init: RequestInit) => {
      const path = url.replace("https://canny.io/api/v1/", "");
      const body = JSON.parse(String(init.body));
      calls.push(`${path}:${body.skip ?? ""}`);
      expect(body.apiKey).toBe("k");
      const out = path === "boards/list" ? { boards: [{ id: "b1", name: "Feature requests" }] }
        : path === "posts/list" ? { posts: body.skip ? [] : [{ id: "p1", title: "SSO", details: "SAML", status: "under review", url: "https://x.canny.io/p/sso", created: "2026-02-01", author: { id: "u1", email: "a@acme.co", companies: [{ name: "Acme" }] } }], hasMore: false }
        : { votes: body.skip ? [] : [{ id: "v1", voter: { id: "u1", email: "a@acme.co" } }, { id: "v2", voter: { id: "u2", email: "b@pine.dev", companies: [] }, created: "2026-02-02" }], hasMore: !body.skip };
      return new Response(JSON.stringify(out), { status: 200 });
    }) as never;
    const ideas = await fetchCanny("k");
    expect(ideas).toHaveLength(1);
    expect(ideas[0]).toMatchObject({ id: "p1", area: "Feature requests", author: { id: "u1", company: "Acme" } });
    expect(ideas[0]!.votes.map(v => v.id)).toEqual(["u2"]); // the author's own vote counts once
    expect(calls).toEqual(["boards/list:", "posts/list:0", "votes/list:0", "votes/list:100"]);
  });

  it("reads Aha! ideas and endorsements, and refuses a bad subdomain", async () => {
    globalThis.fetch = vi.fn(async (url: string, init: RequestInit) => {
      expect(url.startsWith("https://acme.aha.io/api/v1/")).toBe(true);
      expect((init.headers as Record<string, string>).authorization).toBe("Bearer k");
      if (url.includes("/endorsements")) return new Response(JSON.stringify({ idea_endorsements: [{ id: 9, created_at: "2026-03-01", endorsed_by_portal_user: { name: "Bo", email: "bo@pine.dev" }, idea_organization: { name: "Pine" } }], pagination: { total_pages: 1 } }));
      return new Response(JSON.stringify({ ideas: [{ reference_num: "APP-I-1", name: "Exports", description: { body: "<p>CSV</p>" }, workflow_status: { name: "Future consideration" }, categories: [{ name: "Data" }], url: "https://acme.aha.io/ideas/ideas/APP-I-1", created_by_portal_user: { id: 1, name: "Ana", email: "ana@acme.co" } }], pagination: { total_pages: 1 } }));
    }) as never;
    const ideas = await fetchAha("Acme.aha.io", "k");
    expect(ideas).toEqual([expect.objectContaining({ id: "APP-I-1", area: "Data", body: "<p>CSV</p>", votes: [expect.objectContaining({ id: "9", company: "Pine", email: "bo@pine.dev" })] })]);
    await expect(fetchAha("evil.test/x", "k")).rejects.toThrow("aha_subdomain");
  });

  it("reads Experience Cloud ideas and up-votes, leaving out the author's own vote", async () => {
    const sf = {
      instanceUrl: "https://acme.my.salesforce.com",
      async *query<T>(soql: string): AsyncGenerator<T[]> {
        if (soql.includes("FROM Idea")) yield [{ Id: "087A", Title: "Bulk edit", Body: "Please", Status: "Under Consideration", Categories: "Admin;Data", CreatedById: "005A", CreatedBy: { Email: "ana@acme.co", Contact: { Account: { Name: "Acme" } } } }] as T[];
        else yield [{ Id: "v1", ParentId: "087A", CreatedById: "005A" }, { Id: "v2", ParentId: "087A", CreatedById: "005B", CreatedBy: { Email: "bo@pine.dev", Contact: { Account: { Name: "Pine" } } } }] as T[];
      },
    };
    const ideas = await fetchSalesforceIdeas(sf);
    expect(ideas[0]).toMatchObject({ url: "https://acme.my.salesforce.com/087A", area: "Admin", author: { company: "Acme" } });
    expect(ideas[0]!.votes).toEqual([expect.objectContaining({ id: "v2", company: "Pine" })]);
  });
});

describe.skipIf(!reachable && !process.env.CI)("writing an ideas plan", () => {
  it("creates initiatives and requests once, and a second run adds only new votes", async () => {
    const [ws] = await db.insert(workspaces).values({ slug: `ideas-${Math.random().toString(36).slice(2, 10)}`, name: "Ideas" }).returning();
    try {
      // A colleague already in Crumb puts the new voter on that account.
      const [pine] = await db.insert(accounts).values({ workspaceId: ws!.id, name: "Pine Labs" }).returning();
      await db.insert(accountUsers).values({ workspaceId: ws!.id, accountId: pine!.id, email: "eve@pine.dev", name: "Eve", initials: "E" });
      const first = await writeImportPlan(ws!, planIdeas("canny", [idea()]), { source: "canny", label: "Canny" });
      expect(first).toMatchObject({ created: 4, initiatives: 1, areas: 1, accountsCreated: 3, skipped: 0 });
      const [bo] = await db.select().from(accountUsers).where(and(eq(accountUsers.workspaceId, ws!.id), eq(accountUsers.email, "bo@pine.dev")));
      expect(bo!.accountId).toBe(pine!.id);
      const rows = await db.select().from(items).where(eq(items.workspaceId, ws!.id));
      expect(new Set(rows.map(r => r.source))).toEqual(new Set(["canny"]));
      expect(rows.every(r => r.status === "planned" && r.initiativeId)).toBe(true);
      const [init] = await db.select().from(initiatives).where(eq(initiatives.workspaceId, ws!.id));
      expect(init!.name).toBe("Dark mode");

      const more = planIdeas("canny", [idea({ votes: [...idea().votes, { id: "u9", email: "di@harbor.co", name: "Di", company: "Harbor Foods" }] })]);
      expect((await previewPlan(ws!, more, "canny")).counts).toMatchObject({ requests: 5, newRequests: 1 });
      const second = await writeImportPlan(ws!, more, { source: "canny", label: "Canny" });
      expect(second).toMatchObject({ created: 1, initiatives: 0, areas: 0, accountsCreated: 0, skipped: 4 });
      const harbor = await db.select().from(accounts).where(eq(accounts.workspaceId, ws!.id));
      expect(harbor.filter(a => a.name === "Harbor Foods")).toHaveLength(1);
    } finally {
      await db.delete(workspaces).where(inArray(workspaces.id, [ws!.id]));
    }
  });
});
