import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, accounts, accountUsers, items, productAreas, workspaces } from "@crumb/db";
import { cleanSummary } from "@/lib/ai/summarize";
import { summaryRequests } from "@/lib/summaries";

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
});
