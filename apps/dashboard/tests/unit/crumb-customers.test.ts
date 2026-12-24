import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, accounts, accountUsers, customFields, workspaces, workspaceUsers } from "@crumb/db";
import { syncCrumbCustomers } from "@/lib/crumb-customers";

// Every workspace becomes an account in Crumb's own feedback workspace. Runs
// against Postgres (DATABASE_URL) with Stripe stubbed; skipped without one.
const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("Crumb's own customers", () => {
  const created: string[] = [];
  const tag = randomUUID().slice(0, 8);
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  afterAll(async () => { if (created.length) await db.delete(workspaces).where(inArray(workspaces.id, created)); });

  async function workspace(key: string, values: Partial<typeof workspaces.$inferInsert> = {}, people: [string, string][] = []) {
    const [ws] = await db.insert(workspaces).values({ slug: `${key}-${tag}`, name: key, ...values }).returning();
    created.push(ws!.id);
    for (const [email, role] of people) {
      await db.insert(workspaceUsers).values({ workspaceId: ws!.id, email, name: email, role, initials: "X" });
    }
    return ws!;
  }
  function stripe(customer: string | null) {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => Response.json({
      has_more: false,
      data: customer && new URL(String(input)).searchParams.get("status") === "active"
        ? [{ id: "s", status: "active", currency: "usd", customer: { id: customer }, items: { data: [{ quantity: 1, price: { unit_amount: 1900, currency: "usd", recurring: { interval: "month", interval_count: 1 } } }] } }]
        : [],
    })));
  }

  it("does nothing until the deployment names a workspace", async () => {
    vi.stubEnv("CRUMB_FEEDBACK_WORKSPACE", "");
    expect(await syncCrumbCustomers()).toBeNull();
  });

  it("adds, links, renames and prices customers, and skips demo ones", async () => {
    const mail = (who: string) => `${who}-${tag}@acme.dev`;
    const home = await workspace("home", {}, [[mail("me"), "admin"]]);
    const paid = await workspace("paid", { planId: "team", subscriptionStatus: "active", stripeCustomerId: `cus_${tag}` }, [[mail("ana"), "admin"], [mail("bo"), "viewer"]]);
    const big = await workspace("big", { enterprise: true }, [[mail("cy"), "admin"], [mail("ana"), "pm"]]);
    const demo = await workspace("demo", {}, [[mail("dee"), "admin"]]);
    const review = await workspace("review", {}, [[`r-${tag}@googol.example`, "admin"]]);
    // "big" wrote in through the widget before the first sync.
    const [early] = await db.insert(accounts).values({ workspaceId: home.id, name: `big (${big.slug})`, customValues: { keep: "me" } }).returning();
    vi.stubEnv("CRUMB_TIER", "cloud");
    vi.stubEnv("CRUMB_FEEDBACK_WORKSPACE", home.slug);
    vi.stubEnv("CRUMB_DEMO_WORKSPACE", demo.slug);
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
    stripe(`cus_${tag}`);

    const rows = async () => new Map((await db.select().from(accounts).where(eq(accounts.workspaceId, home.id))).map(a => [a.externalCrmId, a]));
    await syncCrumbCustomers();
    let got = await rows();
    const [field] = await db.select().from(customFields).where(and(eq(customFields.workspaceId, home.id), eq(customFields.label, "Plan")));
    expect(got.has(home.id) || got.has(demo.id) || got.has(review.id)).toBe(false);
    expect(got.get(paid.id)).toMatchObject({ name: `paid (${paid.slug})`, arrCents: 228_00, arrSource: "stripe", customValues: { [field!.id]: "Team" } });
    expect(got.get(big.id)).toMatchObject({ id: early!.id, arrCents: 0, customValues: { keep: "me", [field!.id]: "Enterprise" } });
    const people = await db.select().from(accountUsers).where(inArray(accountUsers.accountId, [got.get(paid.id)!.id, early!.id]));
    expect(people.filter(p => p.email === mail("ana"))).toHaveLength(1);
    expect(people.find(p => p.email === mail("bo"))).toMatchObject({ role: "member" });
    expect(people.find(p => p.email === mail("cy"))).toMatchObject({ role: "admin", accountId: early!.id });

    // Next hour: renamed, and the subscription ended. Same account, no twin.
    const before = got.size;
    await db.update(workspaces).set({ name: "renamed" }).where(eq(workspaces.id, paid.id));
    stripe(null);
    await syncCrumbCustomers();
    got = await rows();
    expect(got.size).toBe(before);
    expect(got.get(paid.id)).toMatchObject({ name: `renamed (${paid.slug})`, arrCents: 0 });
  });
});
