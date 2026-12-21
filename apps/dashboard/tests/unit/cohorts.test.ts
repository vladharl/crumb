import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, accounts, accountUsers, analyticsConnections, cohortMembers, cohorts, items, workspaces } from "@crumb/db";
import { personEmail } from "@/lib/integrations/analytics/posthog";
import { amplitudeFileEmails, s3Location } from "@/lib/integrations/analytics/amplitude";
import { syncConnection } from "@/lib/integrations/analytics/sync";
import { matchesAccountFilters, readAccountFilters, withAccountFilters, hasAccountFilters } from "@/lib/account-filters";
import { filtersSql } from "@/lib/insights/scope-sql";
import { parseScope, scopeQuery } from "@/lib/insights/scope";

// Audit #55: requesters segmented by what they do in the product, from
// PostHog or Amplitude cohorts, as a filter in the Inbox, Insights and Map.

describe("reading people", () => {
  it("finds a PostHog person's email in properties, then distinct ids", () => {
    expect(personEmail({ properties: { email: " Ana@Acme.io " } })).toBe("ana@acme.io");
    expect(personEmail({ properties: {}, distinct_ids: ["01HX…", "bo@globex.com"] })).toBe("bo@globex.com");
    expect(personEmail({ properties: { email: "not an email" }, distinct_ids: ["anon-1"] })).toBeNull();
  });

  it("reads an Amplitude file as JSON or CSV", () => {
    const json = amplitudeFileEmails(JSON.stringify([
      { amplitude_id: 1, user_id: "ana@acme.io" },
      { amplitude_id: 2, user_id: "u-2", user_properties: { email: "Bo@Globex.com" } },
      { amplitude_id: 3, user_id: "u-3" },
    ]));
    expect([...json.emails].sort()).toEqual(["ana@acme.io", "bo@globex.com"]);
    expect(json.size).toBe(3);
    const csv = amplitudeFileEmails('amplitude_id,user_id,email\n1,u-1,"ana@acme.io"\n2,bo@globex.com,\n3,u-3,\n');
    expect([...csv.emails].sort()).toEqual(["ana@acme.io", "bo@globex.com"]);
    expect(csv.size).toBe(3);
    expect(amplitudeFileEmails("ana@acme.io\nu-2\n").emails).toEqual(new Set(["ana@acme.io"]));
    expect(amplitudeFileEmails("").size).toBe(0);
  });

  it("follows a cohort file's redirect only to https S3", () => {
    expect(s3Location("https://amp-cohorts.s3.amazonaws.com/x.csv?sig=1")).toMatch(/^https:\/\/amp-cohorts/);
    expect(s3Location("http://amp-cohorts.s3.amazonaws.com/x.csv")).toBeNull();
    expect(s3Location("https://evil.example/x.csv")).toBeNull();
    expect(s3Location(null)).toBeNull();
  });
});

describe("the cohort filter", () => {
  const C = "0b6a3d5e-1111-4a2b-9c3d-000000000001";
  it("round-trips in the URL and matches the requester's cohorts", () => {
    const f = readAccountFilters(new URLSearchParams(`cohort=${C}&arr=lt10k`));
    expect(f.cohort).toBe(C);
    expect(hasAccountFilters({ arr: null, cohort: C, fields: {} })).toBe(true);
    expect(withAccountFilters(new URLSearchParams("q=x"), f).toString()).toBe(`q=x&arr=lt10k&cohort=${C}`);
    expect(readAccountFilters(new URLSearchParams("cohort=nope")).cohort).toBeUndefined();
    const row = { accountArrCents: 0, accountFields: {}, cohorts: [C] };
    expect(matchesAccountFilters(row, { arr: null, cohort: C, fields: {} })).toBe(true);
    expect(matchesAccountFilters({ ...row, cohorts: [] }, { arr: null, cohort: C, fields: {} })).toBe(false);
    // A cohort that is gone doesn't empty the inbox from an old link.
    expect(matchesAccountFilters({ ...row, cohorts: [] }, { arr: null, cohort: C, fields: {} }, new Set())).toBe(true);
  });

  it("is part of the Insights scope", () => {
    const s = parseScope({ cohort: C });
    expect(s.cohort).toBe(C);
    expect(scopeQuery(s)).toBe(`cohort=${C}`);
  });
});

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("cohort sync", () => {
  const created: string[] = [];
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  afterAll(async () => { if (created.length) await db.delete(workspaces).where(inArray(workspaces.id, created)); });

  async function setup(provider: "posthog" | "amplitude", secret: string, config: Record<string, string>) {
    const [ws] = await db.insert(workspaces).values({ slug: `coh-${randomUUID().slice(0, 8)}`, name: "Cohort test" }).returning();
    created.push(ws!.id);
    const [acct] = await db.insert(accounts).values({ workspaceId: ws!.id, name: "Acme" }).returning();
    const people = await db.insert(accountUsers).values([
      { workspaceId: ws!.id, accountId: acct!.id, email: "Ana@acme.io", name: "Ana", initials: "A" },
      { workspaceId: ws!.id, accountId: acct!.id, email: "bo@acme.io", name: "Bo", initials: "B" },
    ]).returning();
    const [conn] = await db.insert(analyticsConnections).values({ workspaceId: ws!.id, provider, secret, config }).returning();
    return { ws: ws!, acct: acct!, ana: people[0]!, bo: people[1]!, conn: conn! };
  }

  it("lists PostHog cohorts, pulls the selected ones page by page, and links known people", async () => {
    const { ws, acct, ana, bo, conn } = await setup("posthog", "phx_testkey1234567890", { region: "eu", projectId: "42" });
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push(url.pathname + url.search);
      expect(url.origin).toBe("https://eu.posthog.com");
      expect((init?.headers as Record<string, string>).authorization).toBe("Bearer phx_testkey1234567890");
      if (url.pathname === "/api/projects/42/cohorts/") {
        return Response.json({ next: null, results: [{ id: 7, name: "Used exports", count: 3 }, { id: 8, name: "Old", count: 1, deleted: true }] });
      }
      if (url.pathname === "/api/projects/42/cohorts/7/persons/") {
        if (url.searchParams.get("offset") === "2") {
          // A `next` on another host is never followed with the key.
          return Response.json({ next: "https://evil.example/steal", results: [{ properties: {}, distinct_ids: ["stranger@else.io"] }] });
        }
        return Response.json({
          next: "https://eu.posthog.com/api/projects/42/cohorts/7/persons/?format=json&limit=500&offset=2",
          results: [{ properties: { email: "ana@ACME.io" } }, { properties: {}, distinct_ids: ["anon"] }],
        });
      }
      return new Response("not found", { status: 404 });
    }));

    expect(await syncConnection(conn)).toEqual({ ok: true, cohorts: 1, pulled: 0 });
    const [c] = await db.select().from(cohorts).where(eq(cohorts.connectionId, conn.id));
    expect(c).toMatchObject({ externalId: "7", name: "Used exports", size: 3, selected: false });

    await db.update(cohorts).set({ selected: true }).where(eq(cohorts.id, c!.id));
    expect(await syncConnection(conn)).toEqual({ ok: true, cohorts: 1, pulled: 1 });
    expect(calls.some(u => u.includes("evil"))).toBe(false);
    const members = await db.select().from(cohortMembers).where(eq(cohortMembers.cohortId, c!.id));
    expect(members.map(m => m.accountUserId)).toEqual([ana.id]);
    expect((await db.select().from(cohorts).where(eq(cohorts.id, c!.id)))[0]).toMatchObject({ matched: 1, size: 3, error: null });

    // Pulled again only after an hour, unless forced.
    const before = calls.length;
    await syncConnection(conn);
    expect(calls.length - before).toBe(1); // the list only

    // Insights narrows to requests whose submitter is in the cohort.
    const base = { workspaceId: ws.id, accountId: acct.id, title: "x", body: "", type: "idea", status: "open" } as const;
    await db.insert(items).values([
      { ...base, submitterId: ana.id, seq: 1, shortId: "FB-1" },
      { ...base, submitterId: bo.id, seq: 2, shortId: "FB-2" },
    ]);
    const ids = async (q: Record<string, string>) => (await db.execute(sql`select i.short_id from items i where ${filtersSql(ws.id, parseScope(q), ana.id)} order by 1`) as unknown as Array<{ short_id: string }>).map(r => r.short_id);
    expect(await ids({})).toEqual(["FB-1", "FB-2"]);
    expect(await ids({ cohort: c!.id })).toEqual(["FB-1"]);
    // A cohort that is gone stops filtering.
    expect(await ids({ cohort: randomUUID() })).toEqual(["FB-1", "FB-2"]);

    // Gone from PostHog: gone here, with its links.
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ next: null, results: [] })));
    await syncConnection(conn);
    expect(await db.select().from(cohorts).where(eq(cohorts.connectionId, conn.id))).toEqual([]);
    expect(await db.select().from(cohortMembers).where(eq(cohortMembers.cohortId, c!.id))).toEqual([]);
  });

  it("downloads an Amplitude cohort: request, wait, then the file through its S3 redirect", async () => {
    const { conn, bo } = await setup("amplitude", "apikey1234567890abcd:secret1234567890abcd", { region: "us" });
    await db.insert(cohorts).values({ workspaceId: conn.workspaceId, connectionId: conn.id, externalId: "abc", name: "Churned from boards", selected: true });
    let polls = 0;
    const basic = `Basic ${Buffer.from("apikey1234567890abcd:secret1234567890abcd").toString("base64")}`;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const auth = (init?.headers as Record<string, string> | undefined)?.authorization;
      if (url.hostname.endsWith("amazonaws.com")) {
        expect(auth).toBeUndefined(); // the key never goes to S3
        return new Response("amplitude_id,user_id\n1,BO@acme.io\n2,u-2\n");
      }
      expect(url.origin).toBe("https://amplitude.com");
      expect(auth).toBe(basic);
      if (url.pathname === "/api/3/cohorts") return Response.json({ cohorts: [{ id: "abc", name: "Churned from boards", size: 2 }, { id: "old", name: "x", archived: true }] });
      if (url.pathname === "/api/5/cohorts/request/abc") return Response.json({ request_id: "r1", cohort_id: "abc" }, { status: 202 });
      if (url.pathname === "/api/5/cohorts/request-status/r1") return Response.json({ async_status: polls++ ? "JOB COMPLETED" : "JOB INPROGRESS" }, { status: polls > 1 ? 200 : 202 });
      if (url.pathname === "/api/5/cohorts/request/r1/file") return new Response(null, { status: 302, headers: { location: "https://amp.s3.amazonaws.com/r1.csv?sig=x" } });
      return new Response("nope", { status: 404 });
    }));
    // The 5-second wait between status checks, skipped.
    vi.stubGlobal("setTimeout", ((fn: () => void) => { fn(); return 0; }) as unknown as typeof setTimeout);
    expect(await syncConnection(conn)).toEqual({ ok: true, cohorts: 1, pulled: 1 });
    expect(polls).toBe(2);
    const [c] = await db.select().from(cohorts).where(and(eq(cohorts.connectionId, conn.id), eq(cohorts.externalId, "abc")));
    expect(c).toMatchObject({ matched: 1, size: 2, error: null });
    expect((await db.select().from(cohortMembers).where(eq(cohortMembers.cohortId, c!.id))).map(m => m.accountUserId)).toEqual([bo.id]);
  });

  it("keeps a refused key's error on the connection", async () => {
    const { conn } = await setup("posthog", "phx_badkey1234567890", { region: "us", projectId: "1" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 401 })));
    expect(await syncConnection(conn)).toEqual({ ok: false, error: "The key was refused." });
    expect((await db.select().from(analyticsConnections).where(eq(analyticsConnections.id, conn.id)))[0]!.error).toBe("The key was refused.");
  });
});
