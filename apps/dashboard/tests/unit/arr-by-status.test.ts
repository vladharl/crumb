import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, accounts, accountUsers, items, workspaces } from "@crumb/db";
import { loadStatusArr, type Ctx } from "@/lib/insights/data";
import { parseScope } from "@/lib/insights/scope";

// Reports show open, in review and set aside as one "Open" line. A customer
// with requests in two of them must count once there. Needs Postgres.
const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("ARR by status (db)", () => {
  let ws: string;
  beforeAll(async () => {
    const [w] = await db.insert(workspaces).values({ slug: `arr-st-${randomUUID().slice(0, 8)}`, name: "Arr status" }).returning();
    ws = w!.id;
    const [a] = await db.insert(accounts).values({ workspaceId: ws, name: "Alpha", arrCents: 1_000_000 }).returning();
    const [u] = await db.insert(accountUsers).values({ workspaceId: ws, accountId: a!.id, email: "a@alpha.test", name: "A", initials: "A" }).returning();
    await db.insert(items).values((["open", "review", "deferred", "planned"] as const).map((status, i) => (
      { workspaceId: ws, accountId: a!.id, submitterId: u!.id, seq: i + 1, shortId: `FB-${i + 1}`, title: status, body: "x", type: "idea" as const, status })));
  });
  afterAll(async () => {
    if (!ws) return;
    await db.delete(items).where(eq(items.workspaceId, ws));
    await db.delete(workspaces).where(eq(workspaces.id, ws));
  });

  it("counts a customer once in the joined open line", async () => {
    const ctx: Ctx = { ws, s: parseScope({}), me: randomUUID(), now: new Date(), hideArr: false };
    const by = Object.fromEntries((await loadStatusArr(ctx, true)).map(r => [r.status, r]));
    expect(by.open).toMatchObject({ n: 3, arr: 1_000_000 });
    expect(by.planned).toMatchObject({ n: 1, arr: 1_000_000 });
    expect((await loadStatusArr(ctx)).map(r => r.status).sort()).toEqual(["deferred", "open", "planned", "review"]);
  });
});
