import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, accounts, workspaces } from "@crumb/db";
import { arrSums, type ArrAccount } from "@/lib/arr-sum";

const A = (id: string, k: number, level = "account", parentId: string | null = null): ArrAccount => ({ id, arrCents: k, level, parentId });

describe("arrSums", () => {
  const { arr, count } = arrSums([A("g", 300, "parent"), A("e", 100, "account", "g"), A("w", 200, "account", "g"), A("s", 0, "location", "e"), A("solo", 50)]);
  it("counts each company once", () => {
    expect(arr(["g", "e", "w", "solo"])).toBe(350);
    expect(arr(["e", "w"])).toBe(300);
    expect(arr(["s"])).toBe(100);
    expect(arr(["s", "e", "e"])).toBe(100);
    expect(arr([])).toBe(0);
    expect(count(["s", "e", "g"])).toBe(2);
  });
  it("takes what is under a parent when that is more than its own", () => {
    expect(arrSums([A("g", 0, "parent"), A("e", 100, "account", "g")]).arr(["g"])).toBe(100);
  });
});

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
describe.skipIf(!reachable && !process.env.CI)("arrSums and the SQL (db)", () => {
  let ws: string, all: ArrAccount[] = [];
  beforeAll(async () => {
    ws = (await db.insert(workspaces).values({ slug: `arr-${randomUUID().slice(0, 8)}`, name: "Arr" }).returning())[0]!.id;
    // 40 accounts in random trees, from a fixed seed.
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 40; i++) {
      const parent = i > 4 && rnd(3) ? all[rnd(all.length)]! : null;
      const level = parent ? (rnd(2) ? "location" : "account") : (rnd(3) ? "account" : "parent");
      const [a] = await db.insert(accounts).values({ workspaceId: ws, name: `A${i}`, arrCents: rnd(4) * 1000, level, parentAccountId: parent?.id ?? null }).returning();
      all.push({ id: a!.id, arrCents: a!.arrCents, level, parentId: parent?.id ?? null });
    }
  });
  afterAll(async () => { if (ws) await db.delete(workspaces).where(eq(workspaces.id, ws)); });

  it("give the same answers", async () => {
    const { arr, count } = arrSums(all);
    for (let i = 1; i <= 30; i++) {
      const ids = all.filter((_, j) => (j * i * 7 + i) % 5 < 1 + (i % 3)).map(a => a.id);
      const list = sql`array[${sql.join(ids.map(x => sql`${x}::uuid`), sql`, `)}]::uuid[]`;
      const [r] = (await db.execute(sql`select crumb_accounts_arr(${list}) as arr, crumb_accounts_count(${list}) as n`)) as unknown as Array<{ arr: string; n: number }>;
      expect([arr(ids), count(ids)]).toEqual([Number(r!.arr), Number(r!.n)]);
    }
  });
});
