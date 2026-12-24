import "server-only";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { db, accounts, accountUsers, customFields, workspaceUsers, workspaces } from "@crumb/db";
import { writeArr } from "@/lib/arr-sources";
import { isDemo } from "@/lib/demo";
import { inTrial, planDisplayName, workspacePlan } from "@/lib/entitlements";
import { arrByCustomer, listBilledSubscriptions } from "@/lib/integrations/billing/stripe";
import { log } from "@/lib/log";
import { feedbackAccountName, feedbackSlug } from "@/lib/product-feedback";

// Crumb's own customers, in the workspace that collects feedback about Crumb
// (CRUMB_FEEDBACK_WORKSPACE). Every other workspace on this deployment is an
// account there and its teammates are that account's people, so nobody keeps a
// CRM for it. Runs with the hourly crm-sync cron. ARR comes from the Stripe
// account Crumb bills through. Nothing is emailed and nothing is ever deleted.

const PROVIDER = "crumb"; // accounts.external_crm_provider; the id is the workspace's.
const PLAN_FIELD = "Plan";
const PLANS = ["Free", "Trial", "Team", "Growth", "Enterprise"];
// Reserved names (RFC 2606): demo and review workspaces, not customers.
const PLACEHOLDER = /[@.](example|invalid|test|localhost)$|@example\.(com|net|org)$/i;

export type CrumbCustomersResult = { accounts: number; people: number; arrChanged: number | null };

export async function syncCrumbCustomers(): Promise<CrumbCustomersResult | null> {
  const slug = feedbackSlug();
  if (!slug) return null;
  const [home] = await db.select().from(workspaces).where(eq(workspaces.slug, slug)).limit(1);
  if (!home) return null;

  const [others, members] = await Promise.all([
    db.select().from(workspaces).where(ne(workspaces.id, home.id)),
    db.select().from(workspaceUsers).where(and(ne(workspaceUsers.workspaceId, home.id), isNull(workspaceUsers.deactivatedAt))),
  ]);
  const planField = await planFieldId(home.id);
  const accountByStripe = new Map<string, string>();
  const now = new Date();
  let synced = 0, people = 0;

  // ponytail: one short transaction per workspace; batch it past a few thousand.
  for (const ws of others) {
    const team = members.filter(m => m.workspaceId === ws.id && !PLACEHOLDER.test(m.email));
    if (isDemo(ws) || team.length === 0) continue;
    const name = feedbackAccountName(ws);
    const plan = ws.enterprise ? "Enterprise" : inTrial(ws) ? "Trial" : planDisplayName(workspacePlan(ws));
    await db.transaction(async tx => {
      // The lock the widget takes when it makes an account (lib/public-api).
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${home.id}:${name}`}, 0))`);
      const mine = eq(accounts.workspaceId, home.id);
      let [a] = await tx.select({ id: accounts.id }).from(accounts)
        .where(and(mine, eq(accounts.externalCrmProvider, PROVIDER), eq(accounts.externalCrmId, ws.id))).limit(1);
      // Someone there wrote in before the first sync: take over that account.
      if (!a) [a] = await tx.select({ id: accounts.id }).from(accounts)
        .where(and(mine, eq(accounts.name, name), isNull(accounts.externalCrmId))).limit(1);
      const values = { name, externalCrmProvider: PROVIDER, externalCrmId: ws.id, crmSyncedAt: now, since: ws.createdAt };
      if (a) await tx.update(accounts).set(values).where(eq(accounts.id, a.id));
      else [a] = await tx.insert(accounts).values({ workspaceId: home.id, ...values }).returning({ id: accounts.id });
      if (planField) {
        await tx.update(accounts)
          .set({ customValues: sql`${accounts.customValues} || ${JSON.stringify({ [planField]: plan })}::jsonb` })
          .where(eq(accounts.id, a!.id));
      }
      // Customers are unique by email: a person in two workspaces stays with
      // the account they were added to first.
      const added = await tx.insert(accountUsers).values(team.map(m => ({
        workspaceId: home.id, accountId: a!.id, email: m.email, name: m.name, initials: m.initials,
        role: m.role === "admin" ? "admin" : "member",
      }))).onConflictDoNothing().returning({ id: accountUsers.id });
      people += added.length;
      if (ws.stripeCustomerId) accountByStripe.set(ws.stripeCustomerId, a!.id);
    });
    synced++;
  }

  // A Stripe key pasted in Settings fills ARR by itself (lib/integrations/billing).
  const arrChanged = home.billingStripeKey ? null : await syncArr(home.id, accountByStripe);
  log.info("crumb customers synced", { scope: "crumb/customers", accounts: synced, people, arrChanged });
  return { accounts: synced, people, arrChanged };
}

// null: no Stripe key, or Stripe didn't answer. ARR then stays as it was.
async function syncArr(homeId: string, accountByStripe: Map<string, string>): Promise<number | null> {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key) return null;
  try {
    const values = new Map<string, number>();
    for (const c of arrByCustomer(await listBilledSubscriptions(key))) {
      const id = accountByStripe.get(c.externalId);
      if (id && c.arrCents > 0) values.set(id, c.arrCents);
    }
    return await writeArr(homeId, "stripe", values, { clearMissing: true });
  } catch (err) {
    log.warn("crumb customers: Stripe ARR not read", { scope: "crumb/customers", err: String(err) });
    return null;
  }
}

// The account field that holds each customer's plan, made on the first run.
// null when an admin has a field of that name that isn't a pick list.
async function planFieldId(homeId: string): Promise<string | null> {
  await db.insert(customFields)
    .values({ workspaceId: homeId, entity: "account", label: PLAN_FIELD, type: "select", options: PLANS })
    .onConflictDoNothing();
  const [f] = await db.select({ id: customFields.id }).from(customFields).where(and(
    eq(customFields.workspaceId, homeId), eq(customFields.entity, "account"),
    eq(customFields.label, PLAN_FIELD), eq(customFields.type, "select"),
  )).limit(1);
  return f?.id ?? null;
}
