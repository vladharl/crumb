import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, accounts, accountUsers, initiatives, items, productAreas, workspaces } from "@crumb/db";
import { loadNeeds } from "@/lib/insights/data";
import { parseScope } from "@/lib/insights/scope";

// "What should we build?": how many customers ask comes before what they pay,
// bugs are apart, and what is on the roadmap is not asked again.
const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("loadNeeds (db)", () => {
  let wsId: string | null = null;
  afterAll(async () => { if (wsId) await db.delete(workspaces).where(eq(workspaces.id, wsId)); });

  it("groups ideas by area, counts customers once, keeps bugs apart", async () => {
    const [ws] = await db.insert(workspaces).values({ slug: `needs-${randomUUID().slice(0, 8)}`, name: "N" }).returning();
    wsId = ws!.id;
    const acct = async (name: string, arrCents: number) => {
      const [a] = await db.insert(accounts).values({ workspaceId: ws!.id, name, arrCents }).returning();
      const [u] = await db.insert(accountUsers).values({ workspaceId: ws!.id, accountId: a!.id, email: `${randomUUID()}@x.test`, name: "A", initials: "A" }).returning();
      return { accountId: a!.id, submitterId: u!.id };
    };
    const [big, one, two] = [await acct("Big", 90_000_000), await acct("One", 1_000_000), await acct("Two", 2_000_000)];
    const [chat] = await db.insert(productAreas).values({ workspaceId: ws!.id, name: "Chat", position: 0 }).returning();
    const [road] = await db.insert(initiatives).values({ workspaceId: ws!.id, name: "Planned thing", color: "#000000", seq: 1, shortId: "I-1" }).returning();
    let seq = 0;
    const add = async (who: typeof big, title: string, type: "idea" | "bug", more: object = {}) => {
      seq++;
      const [i] = await db.insert(items).values({ workspaceId: ws!.id, ...who, title, body: "", type, shortId: `FB-${seq}`, seq, ...more }).returning();
      return i!.id;
    };
    await add(big, "Only Big wants this", "idea");
    await add(one, "Search in chat", "idea", { productAreaId: chat!.id });
    await add(two, "Pin a chat", "idea", { productAreaId: chat!.id });
    await add(two, "Mute a chat", "idea", { productAreaId: chat!.id });
    await add(big, "On the roadmap already", "idea", { productAreaId: chat!.id, initiativeId: road!.id });
    await add(big, "Big bug", "bug", { productAreaId: chat!.id });
    const shared = await add(one, "Shared bug", "bug");
    await add(two, "Shared bug again", "bug", { mergedIntoId: shared, status: "duplicate" });
    await add(big, "Fixed bug", "bug", { status: "shipped" });

    const ctx = { ws: ws!.id, s: parseScope({}), me: big.submitterId, now: new Date(), hideArr: false };
    const r = await loadNeeds(ctx);
    expect(r.build.map(b => [b.title, b.n, b.reach, b.arr])).toEqual([["Chat", 3, 2, 3_000_000], ["Only Big wants this", 1, 1, 90_000_000]]);
    expect(r.build[0]!.shortId).toBeNull();
    expect(r.fix.map(b => [b.title, b.reach])).toEqual([["Shared bug", 2], ["Big bug", 1]]);

    const byArr = await loadNeeds({ ...ctx, s: parseScope({ rank: "arr" }) });
    expect(byArr.build[0]!.title).toBe("Only Big wants this");
  });
});
