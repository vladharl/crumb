import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import {
  db, accounts, accountUsers, customerNotifications, initiatives, items, productAreas, replies, statusEvents, usageEvents, workspaces, workspaceUsers,
} from "@crumb/db";
import {
  loadAccountHead, loadAging, loadFunnel, loadKpis, loadNeeds, loadShipped, loadStatusArr, loadThemes, loadTimeline, loadTopAccounts, loadUntold, withScope, type Ctx,
} from "@/lib/insights/data";
import { parseScope } from "@/lib/insights/scope";
import { accountRiskSignals } from "@/lib/insights/churn";
import { untoldRequests } from "@/lib/items/untold";
import { loadAreaTree } from "@/lib/areas";
import { adoptionAround } from "@/lib/usage/signals";
import { qbrActivity } from "@/app/qbr/activity";

// One workspace made to expose wrong sums: a parent company and two accounts
// under it that all ask, a location, requests merged across customers, one
// customer with several requests, an imported contact who never wrote, and an
// old shipped request edited today. Every expected number was counted by hand
// from the list below. Needs Postgres.
const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const K = 100_000; // $1k in cents
const HOUR = 3_600_000, DAY = 24 * HOUR;

describe.skipIf(!reachable && !process.env.CI)("numbers against a hand count (db)", () => {
  let ws: string, ctx: Ctx;
  const acct: Record<string, string> = {}, user: Record<string, string> = {}, item: Record<number, string> = {}, area: Record<string, string> = {};
  const now = Date.now();
  const ago = (ms: number) => new Date(now - ms);

  beforeAll(async () => {
    const [w] = await db.insert(workspaces).values({ slug: `nums-${randomUUID().slice(0, 8)}`, name: "Numbers" }).returning();
    ws = w!.id;
    const [mate] = await db.insert(workspaceUsers).values({ workspaceId: ws, email: `m-${randomUUID()}@nums.test`, name: "Mate", initials: "M", role: "admin" }).returning();
    const acc = async (name: string, k: number, level = "account", parent?: string) => {
      const [a] = await db.insert(accounts).values({ workspaceId: ws, name, arrCents: k * K, level, parentAccountId: parent ? acct[parent] : null }).returning();
      acct[name] = a!.id;
      const [u] = await db.insert(accountUsers).values({ workspaceId: ws, accountId: a!.id, email: `${name}@nums.test`.toLowerCase(), name, initials: "X" }).returning();
      user[name] = u!.id;
    };
    await acc("Group", 300, "parent");
    await acc("East", 100, "account", "Group");
    await acc("West", 200, "account", "Group");
    await acc("Shop1", 0, "location", "East");
    await acc("Solo", 50);
    await acc("Zero", 0);
    await db.insert(accountUsers).values({ workspaceId: ws, accountId: acct.Solo!, email: "imported@nums.test", name: "Imported", initials: "I" });
    const node = async (name: string, parent?: string) => {
      const [n] = await db.insert(productAreas).values({ workspaceId: ws, name, parentId: parent ? area[parent] : null }).returning();
      area[name] = n!.id;
    };
    await node("Product"); await node("Area", "Product"); await node("Sub", "Area");
    const [ini] = await db.insert(initiatives).values({ workspaceId: ws, seq: 1, shortId: "INI-1", name: "Plan", roadmapColumn: "now" }).returning();
    const add = async (n: number, who: string, type: "idea" | "bug", status: string, age: number, more: { area?: string; into?: number; plan?: boolean } = {}) => {
      const [i] = await db.insert(items).values({
        workspaceId: ws, accountId: acct[who]!, submitterId: user[who]!, seq: n, shortId: `FB-${n}`, title: `R${n}`, body: "x", type, status,
        createdAt: ago(age), productAreaId: more.area ? area[more.area] : null, mergedIntoId: more.into ? item[more.into] : null, initiativeId: more.plan ? ini!.id : null,
      }).returning();
      item[n] = i!.id;
    };
    const reply = (n: number, at: number) => db.insert(replies).values({ itemId: item[n]!, workspaceUserId: mate!.id, body: "hi", createdAt: ago(at) });
    const moved = (n: number, to: string, at: number) => db.insert(statusEvents).values({ itemId: item[n]!, fromStatus: "open", toStatus: to, at: ago(at) });
    const told = (n: number, who: string, to: string, at: number) => db.insert(customerNotifications).values({ itemId: item[n]!, accountUserId: user[who]!, kind: "status", channel: "email", toStatus: to, sentAt: ago(at) });

    await add(1, "Group", "idea", "open", 2 * HOUR, { area: "Sub" });              // too new to be late
    await add(2, "East", "idea", "open", 10 * DAY, { area: "Sub" });               // late
    await add(3, "Solo", "bug", "open", 5 * DAY, { area: "Area", plan: true }); await reply(3, 5 * DAY - HOUR); // in time
    await add(4, "West", "bug", "duplicate", 4 * DAY, { into: 3 });
    await add(5, "Solo", "idea", "shipped", 20 * DAY, { area: "Area" }); await moved(5, "shipped", 2 * DAY); await told(5, "Solo", "shipped", 2 * DAY);
    await add(6, "East", "idea", "duplicate", 19 * DAY, { into: 5 });              // never told
    await add(7, "Zero", "idea", "declined", 8 * DAY); await moved(7, "declined", DAY);
    await add(8, "Solo", "idea", "deferred", 3 * DAY, { area: "Area", plan: true }); await reply(8, DAY); // answered, but after 48h
    await add(9, "Zero", "idea", "shipped", 200 * DAY, { area: "Area" }); await moved(9, "shipped", 120 * DAY); await told(9, "Zero", "shipped", 120 * DAY);
    await add(10, "Shop1", "bug", "open", 2 * DAY, { area: "Area" });              // late
    await add(11, "Solo", "question" as "idea", "resolved", 4 * DAY);
    ctx = { ws, s: parseScope({ t: "3m" }), me: mate!.id, now: new Date(now), hideArr: false };
  });
  afterAll(async () => {
    if (!ws) return;
    await db.delete(items).where(eq(items.workspaceId, ws));
    await db.delete(workspaces).where(eq(workspaces.id, ws));
  });

  it("counts open requests and the ARR behind them once per company", async () => {
    const k = await loadKpis(ctx, 24);
    // Open: 1, 2, 3, 8, 10. Behind them Group (which covers East, West and Shop1) and Solo.
    expect([k.open, k.awaiting, k.openArr / K]).toEqual([5, 3, 350]);
    // In the last 3 months: 1, 2, 3, 5, 7, 8, 10, 11.
    expect(k.vol.cur).toBe(8);
    // Under 7 days: 1, 3, 8, 10. From 7 to 30: 2.
    expect((await loadAging(ctx)).map(b => [b.n, b.arr / K])).toEqual([[4, 350], [1, 100], [0, 0], [0, 0]]);
    const open = (await loadStatusArr(ctx, true)).find(r => r.status === "open")!;
    expect([open.n, open.arr / K]).toEqual([5, 350]);
  });

  it("counts a request nobody answered in time as missed", async () => {
    // 3 in time, 8 after the target, 2 and 10 still waiting past it. 1 has time left.
    expect((await loadKpis(ctx, 24)).target).toEqual({ hours: 24, within: 1, of: 4 });
  });

  it("agrees on decisions between the funnel and the decision rate", async () => {
    const [k, f] = await Promise.all([loadKpis(ctx, 24), loadFunnel(ctx)]);
    // Decided: 5, 7, 8, 11.
    expect(k.decided).toEqual({ of: 8, n: 4, shipped: 1, planned: 0, declined: 1, aside: 1, resolved: 1 });
    expect(f).toEqual({ received: 8, replied: 2, decided: 4, shipped: 1, told: 0 });
  });

  it("calls a request told only when everyone who asked was, on every page", async () => {
    expect((await loadUntold(ctx)).rows.map(r => r.shortId)).toEqual(["FB-5"]);
    expect((await untoldRequests(ws)).rows.map(r => [r.shortId, r.people.map(p => p.name)])).toEqual([["FB-5", ["East"]]]);
  });

  it("sums what shipped once per company", async () => {
    const s = await loadShipped(ctx);
    expect(s.list.map(r => [r.shortId, r.accounts, r.arr / K])).toEqual([["FB-5", 2, 150]]);
    expect([s.accounts, s.arr / K]).toEqual([2, 150]);
    expect(await qbrActivity(ws)).toMatchObject({ new_90: 8, shipped_90: 1, open_now: 5 });
  });

  it("gives a customer the requests that theirs were merged into", async () => {
    const at = (name: string) => withScope(ctx, { account: acct[name] });
    expect(await loadAccountHead(at("West"))).toMatchObject({ open: 1, requests: 1, people: 1 });
    // Solo: 3, 5, 8, 11. The imported contact never wrote.
    expect(await loadAccountHead(at("Solo"))).toMatchObject({ open: 2, requests: 4, shipped: 1, people: 1 });
    const top = Object.fromEntries((await loadTopAccounts(ctx)).map(r => [r.name, [r.open, r.fresh]]));
    expect(top).toEqual({ Group: [1, 1], West: [1, 1], East: [1, 2], Solo: [2, 4], Shop1: [1, 1], Zero: [0, 1] });
    expect((await loadTopAccounts(at("West"))).map(r => r.name)).toEqual(["West"]);
    const risk = Object.fromEntries((await accountRiskSignals(ws)).map(r => [r.name, r.openCount]));
    expect(risk).toEqual({ Group: 1, West: 1, East: 1, Solo: 2, Shop1: 1, Zero: 0 });
    // Their own words, and the group's status: nothing from the other customer.
    expect((await loadTimeline(at("East"))).map(e => `${e.kind} ${e.shortId}`)).toEqual(["status FB-6", "asked FB-2", "asked FB-6"]);
  });

  it("adds up the product map once per company, three levels deep", async () => {
    const tree = await loadAreaTree(ws);
    const p = tree.themes[0]!, a = p.areas[0]!, sub = a.subs[0]!;
    // On the map and open: 1 and 2 under Sub, 3, 8 and 10 on Area.
    expect([p, a, sub].map(x => [x.open, x.accounts, x.arrCents / K])).toEqual([[5, 4, 350], [5, 4, 350], [2, 2, 300]]);
    // No plan: 1, 2, 10. On Area itself only 10, which is Shop1's, billed to East.
    expect([p.unplannedArrCents / K, a.ownUnplannedArrCents / K]).toEqual([300, 100]);
    // Solo has two requests in the plan and counts once, with West.
    expect(p.initiatives.map(i => [i.open, i.arrCents / K])).toEqual([[2, 250]]);
    // 9 shipped 120 days ago, whatever was edited since.
    expect(p.shipped90).toBe(1);
    expect(p.coverage).toBeCloseTo(300 / 800);
    expect((await loadThemes(ctx)).rows.map(r => r.cur)).toEqual([6]);
    expect((await loadKpis(withScope(ctx, { area: area.Product }), 24)).open).toBe(5);
    const build = (await loadNeeds(ctx)).build;
    expect(build.map(r => [r.n, r.reach, r.arr / K])).toEqual([[2, 2, 300]]);
  });

  it("counts the customers who used a feature before and after it shipped once per company", async () => {
    const use = (who: string, at: number) => ({ workspaceId: ws, accountId: acct[who]!, accountUserId: user[who]!, name: "export", ts: ago(at) });
    await db.insert(usageEvents).values([use("Solo", 12 * DAY), use("Solo", 3 * DAY), use("East", 2 * DAY), use("Shop1", 2 * DAY), use("Zero", 8 * DAY)]);
    // Shipped 5 days ago, 5 days each side: before Zero; after Solo and East (Shop1 is its location).
    expect(await adoptionAround({ workspaceId: ws, eventNames: ["export"], pivot: ago(5 * DAY), windowDays: 5 })).toEqual({ before: 1, after: 2 });
  });
});
