import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { db, accounts, accountUsers, customFields, items, workspaces, workspaceUsers } from "@crumb/db";
import { customerAccountName, syncCrumbCustomers } from "@/lib/product-customers";

// Crumb's own customer list: every workspace is an account, its team the people.
const tag = randomUUID().slice(0, 8);
const slug = (s: string) => `pc-${s}-${tag}`;
const made: string[] = [];
let target = "";

async function workspace(s: string, name: string, extra: Partial<typeof workspaces.$inferInsert> = {}) {
  const [w] = await db.insert(workspaces).values({ slug: slug(s), name, ...extra }).returning();
  made.push(w!.id);
  return w!;
}
const teammate = async (workspaceId: string, email: string, role = "pm") =>
  (await db.insert(workspaceUsers).values({ workspaceId, email: `${email}-${tag}@t.test`, name: email, role, initials: "TT" }).returning())[0]!;
const accountOf = async (wsId: string) =>
  (await db.select().from(accounts).where(and(eq(accounts.workspaceId, target), eq(accounts.externalCrmId, wsId))))[0];
const personAt = async (email: string) =>
  (await db.select().from(accountUsers).where(and(eq(accountUsers.workspaceId, target), eq(accountUsers.email, `${email}-${tag}@t.test`))))[0];

describe("Crumb's customers (db)", () => {
  beforeAll(async () => {
    vi.stubEnv("CRUMB_TIER", "cloud");
    vi.stubEnv("CRUMB_FEEDBACK_WORKSPACE", slug("fb"));
    vi.stubEnv("CRUMB_FEEDBACK_SKIP", `other, ${slug("test")}`);
    target = (await workspace("fb", "Crumb")).id;
  });
  afterAll(async () => { if (made.length) await db.delete(workspaces).where(inArray(workspaces.id, made)); vi.unstubAllEnvs(); });

  it("follows workspaces and teams, with real revenue only", async () => {
    const paid = await workspace("a", `Acme ${tag}`, { planId: "team", subscriptionStatus: "active", stripeCustomerId: `cus_${tag}` });
    const gift = await workspace("b", `Acme ${tag}`, { planId: "growth", subscriptionStatus: "active", enterprise: true });
    const test = await workspace("test", "Test");
    const ana = await teammate(paid.id, "ana", "admin");
    await teammate(gift.id, "ana"); // the same person in two workspaces
    const bob = await teammate(paid.id, "bob");
    const cat = await teammate(paid.id, "cat");
    const revenue = async () => new Map([[`cus_${tag}`, 22_800]]);

    await syncCrumbCustomers(revenue);
    await syncCrumbCustomers(revenue); // again changes nothing

    const a = (await accountOf(paid.id))!, b = (await accountOf(gift.id))!;
    expect([a.name, b.name]).toEqual([`Acme ${tag}`, `Acme ${tag} (${slug("b")})`]);
    expect([a.arrCents, b.arrCents]).toEqual([22_800, 0]);
    expect(await accountOf(test.id)).toBeUndefined();
    expect(await accountOf(target)).toBeUndefined();
    const [field] = await db.select().from(customFields).where(eq(customFields.workspaceId, target));
    expect([a, b].map(x => x.customValues[field!.id])).toEqual(["Team", "Enterprise"]);
    expect(await personAt("ana")).toMatchObject({ accountId: a.id, role: "admin", externalCrmId: ana.id });
    expect(await customerAccountName(target, gift)).toBe(b.name);

    // Bob wrote in, then both leave; Vlad types a contract by hand; Stripe is down.
    const p = (await personAt("bob"))!;
    await db.insert(items).values({ workspaceId: target, accountId: a.id, submitterId: p.id, seq: 1, shortId: "FB-1", type: "bug", title: "x", body: "x" });
    await db.delete(workspaceUsers).where(inArray(workspaceUsers.id, [bob.id, cat.id]));
    await db.update(accounts).set({ arrCents: 500_000, arrSource: "manual" }).where(eq(accounts.id, b.id));
    await syncCrumbCustomers(async () => null);
    expect(await personAt("bob")).toMatchObject({ externalCrmId: null });
    expect(await personAt("cat")).toBeUndefined();
    expect((await accountOf(paid.id))!.arrCents).toBe(22_800);
    await syncCrumbCustomers(revenue);
    expect((await accountOf(gift.id))!.arrCents).toBe(500_000);

    // Workspaces deleted: Acme keeps its request, without revenue; the other goes.
    await db.delete(workspaces).where(inArray(workspaces.id, [paid.id, gift.id]));
    await syncCrumbCustomers(revenue);
    const kept = await db.select().from(accounts).where(inArray(accounts.id, [a.id, b.id]));
    expect(kept).toMatchObject([{ id: a.id, arrCents: 0, externalCrmId: null }]);
    expect(await personAt("ana")).toBeUndefined();
  });
});
