import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, accounts, accountUsers, items, productAreas, productLines, workspaces, workspaceUsers } from "@crumb/db";
import { loadPortfolio } from "@/lib/insights/data";
import { parseScope } from "@/lib/insights/scope";

// Product lines (migration 0062): a request's line comes from its area or the
// area's theme, and the portfolio counts each line's requests and ARR once.

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("product lines", () => {
  let workspaceId: string | null = null;
  afterAll(async () => { if (workspaceId) await db.delete(workspaces).where(eq(workspaces.id, workspaceId)); });

  it("groups requests by line through the product map", async () => {
    const [ws] = await db.insert(workspaces).values({ slug: `lines-${randomUUID().slice(0, 8)}`, name: "Lines" }).returning();
    workspaceId = ws.id;
    const [me] = await db.insert(workspaceUsers).values({ workspaceId: ws.id, email: `${randomUUID()}@x.test`, name: "Me", initials: "ME", role: "admin" }).returning();
    const [pay, pos] = await db.insert(productLines).values([
      { workspaceId: ws.id, name: "Payments", position: 0 },
      { workspaceId: ws.id, name: "POS", position: 1 },
    ]).returning();
    const [checkout] = await db.insert(productAreas).values({ workspaceId: ws.id, name: "Checkout", productLineId: pay!.id }).returning();
    const [refunds] = await db.insert(productAreas).values({ workspaceId: ws.id, name: "Refunds", parentId: checkout!.id }).returning();
    const [printers] = await db.insert(productAreas).values({ workspaceId: ws.id, name: "Printers", productLineId: pos!.id }).returning();
    const [loose] = await db.insert(productAreas).values({ workspaceId: ws.id, name: "Misc" }).returning();

    const line = async (area: string) => ((await db.execute(sql`select crumb_area_line(${area}::uuid) as l`)) as unknown as Array<{ l: string | null }>)[0]!.l;
    expect(await line(refunds!.id)).toBe(pay!.id);
    expect(await line(printers!.id)).toBe(pos!.id);
    expect(await line(loose!.id)).toBeNull();

    let seq = 0;
    const ask = async (name: string, arr: number, area: string | null, status = "open") => {
      const [a] = await db.insert(accounts).values({ workspaceId: ws.id, name, arrCents: arr }).returning();
      const [u] = await db.insert(accountUsers).values({ workspaceId: ws.id, accountId: a!.id, name: "U", initials: "U", email: `${randomUUID()}@x.test` }).returning();
      seq++;
      await db.insert(items).values({ workspaceId: ws.id, accountId: a!.id, submitterId: u!.id, seq, shortId: `FB-${seq}`, title: `t${seq}`, type: "idea", status, productAreaId: area });
    };
    await ask("A", 100_00, refunds!.id);
    await ask("B", 200_00, checkout!.id);
    await ask("C", 50_00, printers!.id, "shipped");
    await ask("D", 10_00, null);

    const rows = await loadPortfolio({ ws: ws.id, s: parseScope({ t: "all" }), me: me!.id, now: new Date() });
    const by = Object.fromEntries(rows.map(r => [r.name, r]));
    expect(rows.map(r => r.name)).toEqual(["Payments", "POS", "No product line"]);
    expect(by.Payments).toMatchObject({ n: 2, open: 2, awaiting: 2, arr: 300_00, accounts: 2 });
    expect(by.POS).toMatchObject({ n: 1, open: 0, arr: 0, accounts: 0, top: null });
    expect(by["No product line"]).toMatchObject({ n: 1, open: 1, arr: 10_00 });
  });
});
