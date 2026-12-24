import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, accounts, accountUsers, items, productAreas, workspaces } from "@crumb/db";
import { cleanSummary } from "@/lib/ai/summarize";
import { inputsHash, summaryDue, summaryRequests } from "@/lib/summaries";

describe("AI summary cleanup", () => {
  const ids = new Set(["FB-1", "FB-2", "FB-3"]);
  it("keeps only real citations and drops points with none", () => {
    const out = cleanSummary({
      summary: "Teams want SSO.",
      points: [
        { text: "SSO with Okta", cites: ["fb-1", "FB-2", "FB-99", "FB-2"] },
        { text: "Made-up point", cites: ["FB-42"] },
        { text: "", cites: ["FB-3"] },
        { text: "Audit log", cites: "FB-3" },
      ],
    }, ids);
    expect(out).toEqual({ summary: "Teams want SSO.", points: [{ text: "SSO with Okta", cites: ["FB-1", "FB-2"] }] });
    expect(cleanSummary({ points: [] }, ids)).toBeNull();
    expect(cleanSummary(null, ids)).toBeNull();
  });
});

describe("AI summary, when a new one is due", () => {
  const req = (shortId: string, title = "CSV export", status = "new") => ({ shortId, title, body: "", status });
  const now = Date.now();
  const row = (from: ReturnType<typeof req>[], minutesAgo: number) =>
    ({ body: { summary: "s", points: [], inputs: inputsHash(from) }, createdAt: new Date(now - minutesAgo * 60_000) });

  it("is due with no summary yet, and never without requests", () => {
    expect(summaryDue(null, [req("FB-1")], now)).toBe(true);
    expect(summaryDue(null, [], now)).toBe(false);
  });
  it("is due when requests were added or edited, not on a status change", () => {
    const old = row([req("FB-1")], 120);
    expect(summaryDue(old, [req("FB-1")], now)).toBe(false);
    expect(summaryDue(old, [req("FB-1", "CSV export", "shipped")], now)).toBe(false);
    expect(summaryDue(old, [req("FB-2"), req("FB-1")], now)).toBe(true);
    expect(summaryDue(old, [req("FB-1", "PDF export")], now)).toBe(true);
  });
  it("waits an hour between two on its own", () => {
    expect(summaryDue(row([req("FB-1")], 10), [req("FB-2"), req("FB-1")], now)).toBe(false);
  });
});

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const made: string[] = [];

describe.skipIf(!reachable && !process.env.CI)("AI summary input (db)", () => {
  afterAll(async () => { for (const id of made) await db.delete(workspaces).where(eq(workspaces.id, id)); });

  it("skips sources with AI off, redacts, and counts sub-areas", async () => {
    const [ws] = await db.insert(workspaces).values({
      slug: `sum-${randomUUID().slice(0, 8)}`, name: "Acme", aiOffSources: ["zendesk"], redactKinds: ["email"],
    }).returning();
    made.push(ws!.id);
    const [theme] = await db.insert(productAreas).values({ workspaceId: ws!.id, name: "Reporting" }).returning();
    const [sub] = await db.insert(productAreas).values({ workspaceId: ws!.id, name: "Exports", parentId: theme!.id }).returning();
    const [acct] = await db.insert(accounts).values({ workspaceId: ws!.id, name: "Globex" }).returning();
    const [who] = await db.insert(accountUsers).values({ workspaceId: ws!.id, accountId: acct!.id, email: "a@globex.io", name: "A", initials: "A" }).returning();
    const base = { workspaceId: ws!.id, accountId: acct!.id, submitterId: who!.id, type: "idea" };
    await db.insert(items).values([
      { ...base, shortId: "FB-1", seq: 1, title: "CSV export", body: "Mail me at boss@globex.io", productAreaId: sub!.id },
      { ...base, shortId: "FB-2", seq: 2, title: "From Zendesk", body: "", source: "zendesk", productAreaId: theme!.id },
      { ...base, shortId: "FB-3", seq: 3, title: "Elsewhere", body: "" },
    ]);
    const full = (await db.select().from(workspaces).where(eq(workspaces.id, ws!.id)))[0]!;
    const area = await summaryRequests(full, "area", theme!.id);
    expect(area.map(r => r.shortId)).toEqual(["FB-1"]);
    expect(area[0]!.body).not.toContain("boss@globex.io");
    expect(area[0]!.account).toBe("Globex");
    const acc = await summaryRequests(full, "account", acct!.id);
    expect(acc.map(r => r.shortId).sort()).toEqual(["FB-1", "FB-3"]);
    expect(acc[0]!.account).toBeNull();
  });

  it("reads a request merged into another customer's once, in the customer's own words", async () => {
    const [ws] = await db.insert(workspaces).values({ slug: `sum-${randomUUID().slice(0, 8)}`, name: "Acme" }).returning();
    made.push(ws!.id);
    const who = async (name: string) => {
      const [a] = await db.insert(accounts).values({ workspaceId: ws!.id, name }).returning();
      const [u] = await db.insert(accountUsers).values({ workspaceId: ws!.id, accountId: a!.id, email: `${name}@sum.test`, name, initials: "X" }).returning();
      return { workspaceId: ws!.id, accountId: a!.id, submitterId: u!.id, type: "idea" };
    };
    const [globex, initech] = [await who("globex"), await who("initech")];
    const [theirs, own] = await db.insert(items).values([
      { ...initech, shortId: "FB-1", seq: 1, title: "Initech secret plan", body: "private", status: "planned" },
      { ...globex, shortId: "FB-2", seq: 2, title: "Dark mode", body: "" },
    ]).returning();
    await db.insert(items).values([
      { ...globex, shortId: "FB-3", seq: 3, title: "CSV export", body: "", status: "duplicate", mergedIntoId: theirs!.id },
      { ...globex, shortId: "FB-4", seq: 4, title: "Export again", body: "", status: "duplicate", mergedIntoId: theirs!.id },
      { ...globex, shortId: "FB-5", seq: 5, title: "Night theme", body: "", status: "duplicate", mergedIntoId: own!.id },
    ]);
    const full = (await db.select().from(workspaces).where(eq(workspaces.id, ws!.id)))[0]!;
    const got = await summaryRequests(full, "account", globex.accountId);
    expect(got).toHaveLength(2);
    expect(got.map(r => r.status).sort()).toEqual(["open", "planned"]);
    expect(JSON.stringify(got)).not.toMatch(/secret|private|Initech/);
    // The customer it was merged into: only their own request.
    expect((await summaryRequests(full, "account", initech.accountId)).map(r => r.shortId)).toEqual(["FB-1"]);
  });
});
