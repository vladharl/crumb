import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, accounts, accountUsers, billingCustomers, workspaces, type Workspace } from "@crumb/db";
import { arrByCustomer, itemAnnualCents, type StripeSubscription } from "@/lib/integrations/billing/stripe";
import { syncStripeArr, applyStripeArr } from "@/lib/integrations/billing/sync";
import { buildMatchIndex, matchAccount, nameKey } from "@/lib/account-match";
import { arrSourceLabel, arrSourceMayReplace } from "@/lib/arr-sources";

// ARR from the workspace's own Stripe: subscription items annualized, one row
// per customer, matched to accounts by email, domain, then name, and written
// without overwriting manual or CRM ARR. The sync tests run against Postgres
// (DATABASE_URL) with Stripe stubbed; skipped locally when no database answers.

const price = (unit: number, interval: string, extra: Record<string, unknown> = {}) => ({
  unit_amount: unit, currency: "usd", billing_scheme: "per_unit",
  recurring: { interval, interval_count: 1, usage_type: "licensed" }, ...extra,
});

describe("annualizing Stripe prices", () => {
  it("turns each interval into a year and multiplies by seats", () => {
    expect(itemAnnualCents({ quantity: 3, price: price(1000, "month") })).toBe(36_000);
    expect(itemAnnualCents({ quantity: 1, price: price(120_000, "year") })).toBe(120_000);
    expect(itemAnnualCents({ quantity: 1, price: price(500, "week") })).toBe(26_000);
    // Every 3 months.
    expect(itemAnnualCents({ quantity: 1, price: { ...price(9000, "month"), recurring: { interval: "month", interval_count: 3 } } })).toBe(36_000);
    // unit_amount_decimal keeps sub-cent prices.
    expect(itemAnnualCents({ quantity: 1000, price: { ...price(0, "month"), unit_amount: null, unit_amount_decimal: "0.5" } })).toBe(6000);
  });

  it("counts yen as whole units and skips prices with no fixed amount", () => {
    expect(itemAnnualCents({ quantity: 1, price: { ...price(1000, "month"), currency: "jpy" } })).toBe(1_200_000);
    expect(itemAnnualCents({ quantity: 1, price: { ...price(1000, "month"), recurring: { interval: "month", usage_type: "metered" } } })).toBe(0);
    expect(itemAnnualCents({ quantity: 1, price: { ...price(1000, "month"), billing_scheme: "tiered" } })).toBe(0);
    expect(itemAnnualCents({ quantity: 1, price: null })).toBe(0);
  });

  it("sums a customer's billed subscriptions and leaves trials out", () => {
    const cust = { id: "cus_1", name: "Acme", email: "ap@acme.com" };
    const subs: StripeSubscription[] = [
      { id: "s1", status: "active", currency: "usd", customer: cust, items: { data: [{ quantity: 1, price: price(1000, "month") }] } },
      { id: "s2", status: "past_due", currency: "usd", customer: cust, items: { data: [{ quantity: 1, price: price(50_000, "year") }] } },
      { id: "s3", status: "trialing", currency: "usd", customer: cust, items: { data: [{ quantity: 1, price: price(99_999, "year") }] } },
      { id: "s4", status: "active", currency: "usd", customer: { id: "cus_gone", deleted: true }, items: { data: [] } },
    ];
    expect(arrByCustomer(subs)).toEqual([{ externalId: "cus_1", name: "Acme", email: "ap@acme.com", arrCents: 62_000, currency: "usd" }]);
  });
});

describe("matching a customer to an account", () => {
  const index = buildMatchIndex(
    [{ id: "a1", name: "Acme, Inc." }, { id: "a2", name: "Globex" }, { id: "a3", name: "Initech" }, { id: "a4", name: "Initech" }],
    [
      { accountId: "a1", email: "lina@acme.com" },
      { accountId: "a2", email: "sam@globex.io" },
      { accountId: "a2", email: "pat@gmail.com" },
      { accountId: "a3", email: "x@shared.dev" },
      { accountId: "a4", email: "y@shared.dev" },
    ],
  );

  it("tries email, then work domain, then name", () => {
    expect(matchAccount(index, { email: "PAT@gmail.com" })).toEqual({ accountId: "a2", match: "email" });
    expect(matchAccount(index, { email: "billing@acme.com", name: "Globex" })).toEqual({ accountId: "a1", match: "domain" });
    expect(matchAccount(index, { website: "https://www.globex.io/pricing" })).toEqual({ accountId: "a2", match: "domain" });
    expect(matchAccount(index, { email: "ceo@acme-holdings.com", name: "ACME inc" })).toEqual({ accountId: "a1", match: "name" });
  });

  it("never matches on a free-mail domain or on a domain or name two accounts share", () => {
    expect(matchAccount(index, { email: "someone@gmail.com" })).toBeNull();
    expect(matchAccount(index, { email: "z@shared.dev" })).toBeNull();
    expect(matchAccount(index, { name: "Initech" })).toBeNull();
  });

  it("compares names without case, punctuation or a company suffix", () => {
    expect(nameKey("Acme, Inc.")).toBe(nameKey("acme"));
    expect(nameKey("Globex Corporation")).toBe("globex");
    expect(nameKey("Costco")).toBe("costco");
  });
});

describe("ARR source ranking", () => {
  it("lets a source fill an empty account but never overwrite a higher one", () => {
    expect(arrSourceMayReplace("stripe", "manual", 0)).toBe(true);
    expect(arrSourceMayReplace("stripe", "manual", 100)).toBe(false);
    expect(arrSourceMayReplace("stripe", "crm", 100)).toBe(false);
    expect(arrSourceMayReplace("stripe", "token", 100)).toBe(true);
    expect(arrSourceMayReplace("intercom", "stripe", 100)).toBe(false);
    expect(arrSourceLabel("stripe", null)).toBe("from Stripe");
    expect(arrSourceLabel("crm", "salesforce")).toBe("from Salesforce");
    expect(arrSourceLabel("manual", null)).toBeNull();
  });
});

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("Stripe ARR sync", () => {
  const created: string[] = [];
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  afterAll(async () => {
    if (created.length) await db.delete(workspaces).where(inArray(workspaces.id, created));
  });

  async function setup() {
    vi.stubEnv("CRUMB_TIER", "self_host");
    const [ws] = await db.insert(workspaces)
      .values({ slug: `stripe-arr-${randomUUID().slice(0, 8)}`, name: "Stripe ARR test", billingStripeKey: "rk_test_abcdefghijkl" })
      .returning();
    created.push(ws!.id);
    const add = async (name: string, values: Partial<typeof accounts.$inferInsert> = {}, emails: string[] = []) => {
      const [a] = await db.insert(accounts).values({ workspaceId: ws!.id, name, ...values }).returning();
      for (const email of emails) {
        await db.insert(accountUsers).values({ workspaceId: ws!.id, accountId: a!.id, email, name: email, initials: "X" });
      }
      return a!;
    };
    return { ws: ws! as Workspace, add };
  }

  // Stripe answers active subscriptions from `active`, nothing for past_due.
  function stripe(active: StripeSubscription[]) {
    const calls: URL[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push(url);
      expect((init?.headers as Record<string, string>).authorization).toBe("Bearer rk_test_abcdefghijkl");
      const data = url.searchParams.get("status") === "active" ? active : [];
      return Response.json({ object: "list", data, has_more: false });
    }));
    return calls;
  }
  const sub = (id: string, customer: { id: string; name?: string; email?: string }, monthlyCents: number): StripeSubscription => ({
    id, status: "active", currency: "usd", customer, items: { data: [{ quantity: 1, price: price(monthlyCents, "month") }] },
  });
  const arrOf = async (id: string) => (await db.select().from(accounts).where(eq(accounts.id, id)))[0]!;

  it("fills ARR by email, domain and name, keeps manual and CRM ARR, and lists the rest", async () => {
    const { ws, add } = await setup();
    const byEmail = await add("Alpha", {}, ["owner@gmail.com"]);
    const byDomain = await add("Beta", {}, ["lee@beta.io"]);
    const byName = await add("Gamma LLC");
    const manual = await add("Delta", { arrCents: 999_00, arrSource: "manual" }, ["d@delta.com"]);
    const crm = await add("Epsilon", { arrCents: 5_000_00, arrSource: "crm", externalCrmProvider: "hubspot", externalCrmId: "1" }, ["e@epsilon.com"]);
    const calls = stripe([
      sub("s1", { id: "cus_a", email: "owner@gmail.com" }, 10_00),
      sub("s2", { id: "cus_b", email: "billing@beta.io" }, 20_00),
      sub("s3", { id: "cus_c", name: "gamma", email: "x@gamma-group.com" }, 30_00),
      sub("s4", { id: "cus_d", email: "ap@delta.com" }, 40_00),
      sub("s5", { id: "cus_e", email: "ap@epsilon.com" }, 50_00),
      sub("s6", { id: "cus_f", name: "Stranger", email: "a@stranger.dev" }, 60_00),
    ]);

    expect(await syncStripeArr(ws)).toEqual({ ok: true, customers: 6, matched: 5, unmatched: 1, changed: 3 });
    expect(calls.map((u) => u.searchParams.get("status"))).toEqual(["active", "past_due"]);
    expect(calls[0]!.searchParams.getAll("expand[]")).toEqual(["data.customer"]);
    expect(await arrOf(byEmail.id)).toMatchObject({ arrCents: 120_00, arrSource: "stripe" });
    expect(await arrOf(byDomain.id)).toMatchObject({ arrCents: 240_00, arrSource: "stripe" });
    expect(await arrOf(byName.id)).toMatchObject({ arrCents: 360_00, arrSource: "stripe" });
    expect(await arrOf(manual.id)).toMatchObject({ arrCents: 999_00, arrSource: "manual" });
    expect(await arrOf(crm.id)).toMatchObject({ arrCents: 5_000_00, arrSource: "crm" });
    const [stranger] = await db.select().from(billingCustomers)
      .where(and(eq(billingCustomers.workspaceId, ws.id), eq(billingCustomers.externalId, "cus_f")));
    expect(stranger).toMatchObject({ accountId: null, arrCents: 720_00 });
  });

  it("keeps a hand-made link and drops ARR when a subscription ends", async () => {
    const { ws, add } = await setup();
    const target = await add("Zeta");
    stripe([sub("s1", { id: "cus_z", name: "Z Holdings", email: "z@zh.com" }, 100_00)]);
    await syncStripeArr(ws);
    await db.update(billingCustomers).set({ accountId: target.id, match: "manual" })
      .where(and(eq(billingCustomers.workspaceId, ws.id), eq(billingCustomers.externalId, "cus_z")));
    await applyStripeArr(ws.id);
    expect(await arrOf(target.id)).toMatchObject({ arrCents: 1_200_00, arrSource: "stripe" });

    // Next hour: still linked by hand.
    await syncStripeArr(ws);
    expect(await arrOf(target.id)).toMatchObject({ arrCents: 1_200_00, arrSource: "stripe" });

    // Cancelled: no billed subscription left.
    stripe([]);
    await syncStripeArr(ws);
    expect(await arrOf(target.id)).toMatchObject({ arrCents: 0, arrSource: "stripe" });
    const [row] = await db.select().from(billingCustomers).where(eq(billingCustomers.workspaceId, ws.id));
    expect(row).toMatchObject({ accountId: target.id, match: "manual", arrCents: 0 });
  });

  it("says when Stripe refuses the key", async () => {
    const { ws } = await setup();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { type: "invalid_request_error" } }, { status: 401 })));
    expect(await syncStripeArr(ws)).toEqual({ ok: false, error: "key_rejected" });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { type: "invalid_request_error" } }, { status: 403 })));
    expect(await syncStripeArr(ws)).toEqual({ ok: false, error: "key_permission" });
  });
});
