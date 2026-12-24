import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, accounts, accountUsers, items, workspaces } from "@crumb/db";
import { GROUP_ARR } from "@/lib/insights/scope-sql";

// crumb_item_impact (migration 0060): a request's revenue impact over a
// location > account > parent hierarchy, counted once. Runs against Postgres.

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("account roll-up", () => {
  let workspaceId: string | null = null;
  afterAll(async () => { if (workspaceId) await db.delete(workspaces).where(eq(workspaces.id, workspaceId)); });

  it("rolls up without double counting", async () => {
    const [ws] = await db.insert(workspaces).values({ slug: `rollup-${randomUUID().slice(0, 8)}`, name: "Rollup" }).returning();
    workspaceId = ws.id;
    const acc = async (name: string, level: string, arr: number, parent: string | null = null) =>
      (await db.insert(accounts).values({ workspaceId: ws.id, name, level, arrCents: arr, parentAccountId: parent }).returning())[0].id;
    const group = await acc("Burger Group", "parent", 300_000_00);
    const a = await acc("Burger East", "account", 100_000_00, group);
    const b = await acc("Burger West", "account", 200_000_00, group);
    const a1 = await acc("East #1", "location", 0, a);
    const a2 = await acc("East #2", "location", 0, a);
    await acc("West #1", "location", 0, b);
    const solo = await acc("Solo Cafe", "account", 5_000_00);
    let seq = 0;
    const ask = async (accountIds: string[]) => {
      const [first, ...rest] = accountIds;
      const mk = async (accountId: string, mergedIntoId: string | null) => {
        const [u] = await db.insert(accountUsers).values({ workspaceId: ws.id, accountId, name: "U", initials: "U", email: `${randomUUID()}@x.test` }).returning();
        seq++;
        return (await db.insert(items).values({
          workspaceId: ws.id, accountId, submitterId: u.id, seq, shortId: `FB-${seq}`, title: "t", type: "idea", mergedIntoId, status: mergedIntoId ? "duplicate" : "open",
        }).returning())[0].id;
      };
      const head = await mk(first, null);
      for (const r of rest) await mk(r, head);
      const rows = await db.execute(sql`select * from crumb_item_impact(${head})`) as unknown as Array<Record<string, string | number>>;
      const r = rows[0];
      // The query the pages use over many requests answers the same.
      const [fast] = await db.execute(sql`select ${GROUP_ARR} as arr from items i where i.id = ${head}`) as unknown as Array<{ arr: string }>;
      expect(Number(fast!.arr)).toBe(Number(r.arr));
      return { arr: Number(r.arr), locations: Number(r.locations), accounts: Number(r.accounts), parents: Number(r.parents) };
    };
    // Two locations of one account: that account's ARR once.
    expect(await ask([a1, a2])).toEqual({ arr: 100_000_00, locations: 2, accounts: 1, parents: 1 });
    // A location and its parent group: the group covers it.
    expect(await ask([a1, group])).toEqual({ arr: 300_000_00, locations: 3, accounts: 2, parents: 1 });
    // Two accounts in one group: their own ARR, the group once.
    expect(await ask([a, b])).toEqual({ arr: 300_000_00, locations: 3, accounts: 2, parents: 1 });
    // No hierarchy: today's sum.
    expect(await ask([solo, a1])).toEqual({ arr: 105_000_00, locations: 1, accounts: 2, parents: 1 });
    // A parent with no ARR of its own rolls up its children.
    await db.update(accounts).set({ arrCents: 0 }).where(eq(accounts.id, group));
    expect(await ask([group])).toEqual({ arr: 300_000_00, locations: 3, accounts: 2, parents: 1 });
  });
});
