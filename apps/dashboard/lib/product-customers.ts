import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db, accounts, customFields, workspaces, type Workspace } from "@crumb/db";
import { inTrial, workspacePlan, planDisplayName } from "./entitlements";
import { arrByCustomer, listBilledSubscriptions } from "./integrations/billing/stripe";
import { isDemo } from "./demo";
import { feedbackAccountName, feedbackSlug } from "./product-feedback";
import { isCloud } from "./tier";
import { log } from "./log";

// Crumb's own customer list, in place of a CRM. Every workspace on this Cloud
// deployment is an account in the workspace that collects feedback about Crumb
// (CRUMB_FEEDBACK_WORKSPACE), and its teammates are that account's people.
//
// Copied: the workspace's name, plan, start date, renewal date and yearly
// subscription, and its teammates' names and emails. Never anything that
// workspace stores in Crumb: no requests, customers or settings.
//
// Linked by id, like a CRM record: accounts.external_crm_provider 'crumb' +
// the workspace's id, and account_users.external_crm_id = the teammate's id.
// So renames and new emails follow, and what was removed there goes here too.
// Accounts and people added here by hand carry no link and are left alone.
//
// Not customers: the feedback workspace itself, the public demo, and the slugs
// in CRUMB_FEEDBACK_SKIP (test workspaces, comma-separated).

export const CRUMB_PROVIDER = "crumb";
const PLAN_FIELD = "Crumb plan";
const PLANS = ["Free", "Trial", "Team", "Growth", "Enterprise"];

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Ws = Pick<Workspace, "id" | "slug" | "name">;

export function isCustomer(ws: { slug: string }): boolean {
  const skip = (process.env.CRUMB_FEEDBACK_SKIP ?? "").split(",").map(s => s.trim()).filter(Boolean);
  return ws.slug !== feedbackSlug() && !isDemo(ws) && !skip.includes(ws.slug);
}

export function planLabel(ws: Pick<Workspace, "planId" | "subscriptionStatus" | "trialEndsAt" | "enterprise">): string {
  if (ws.enterprise) return "Enterprise";
  return inTrial(ws) || ws.subscriptionStatus === "trialing" ? "Trial" : planDisplayName(workspacePlan(ws));
}

// One writer at a time per feedback workspace: the hourly sync and a widget
// load can meet on a new workspace.
const lock = (tx: Tx, target: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`crumb-customers:${target}`}, 0))`);

// The account for one workspace, made or renamed as needed. The widget finds
// an account by its name, so no two may share one: a name that is taken, or
// that ends like "(slug)", gets the slug.
async function linkAccount(tx: Tx, target: string, ws: Ws): Promise<{ id: string; name: string }> {
  const mine = and(eq(accounts.workspaceId, target), eq(accounts.externalCrmProvider, CRUMB_PROVIDER), eq(accounts.externalCrmId, ws.id));
  const full = feedbackAccountName(ws);
  let [row] = await tx.select({ id: accounts.id, name: accounts.name }).from(accounts).where(mine).limit(1);
  if (!row) {
    // Made by the widget before the first sync, under the full name.
    [row] = await tx.update(accounts).set({ externalCrmProvider: CRUMB_PROVIDER, externalCrmId: ws.id })
      .where(and(eq(accounts.workspaceId, target), eq(accounts.name, full), sql`${accounts.externalCrmId} is null`))
      .returning({ id: accounts.id, name: accounts.name });
  }
  const [taken] = await tx.select({ id: accounts.id }).from(accounts)
    .where(and(eq(accounts.workspaceId, target), sql`lower(${accounts.name}) = lower(${ws.name})`, row ? sql`${accounts.id} <> ${row.id}` : undefined))
    .limit(1);
  const name = taken || /\)\s*$/.test(ws.name) ? full : ws.name;
  if (!row) {
    [row] = await tx.insert(accounts)
      .values({ workspaceId: target, name, arrSource: "crm", externalCrmProvider: CRUMB_PROVIDER, externalCrmId: ws.id })
      .returning({ id: accounts.id, name: accounts.name });
  } else if (row.name !== name) {
    await tx.update(accounts).set({ name }).where(eq(accounts.id, row.id));
  }
  return { id: row!.id, name };
}

// The account name a widget token carries: the linked account's, made now if
// this workspace is newer than the last sync.
export async function customerAccountName(target: string, ws: Ws): Promise<string> {
  if (!isCloud() || !isCustomer(ws)) return feedbackAccountName(ws);
  return db.transaction(async tx => {
    await lock(tx, target);
    return (await linkAccount(tx, target, ws)).name;
  });
}

// Yearly subscription per Stripe customer, from Crumb's own Stripe. Null when
// it can't be read, so a bad hour keeps the last known revenue. A test-mode
// key bills nobody.
async function revenue(): Promise<Map<string, number> | null> {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key || /_test_/.test(key)) return new Map();
  try {
    return new Map(arrByCustomer(await listBilledSubscriptions(key)).map(c => [c.externalId, c.arrCents]));
  } catch (err) {
    log.warn("crumb customers: revenue not read", { scope: "crumb/customers", err: String(err) });
    return null;
  }
}

export type CustomerSync = { accounts: number; people: number };

export async function syncCrumbCustomers(readRevenue: () => Promise<Map<string, number> | null> = revenue): Promise<CustomerSync | null> {
  const slug = feedbackSlug();
  if (!slug || !isCloud()) return null;
  const [target] = await db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.slug, slug)).limit(1);
  if (!target) return null;
  const arr = await readRevenue();

  return db.transaction(async tx => {
    await lock(tx, target.id);
    const all = (await tx.select({
      id: workspaces.id, slug: workspaces.slug, name: workspaces.name, planId: workspaces.planId,
      subscriptionStatus: workspaces.subscriptionStatus, trialEndsAt: workspaces.trialEndsAt, enterprise: workspaces.enterprise,
      stripeCustomerId: workspaces.stripeCustomerId, currentPeriodEnd: workspaces.currentPeriodEnd, createdAt: workspaces.createdAt,
    }).from(workspaces).orderBy(workspaces.createdAt)).filter(isCustomer);

    await tx.insert(customFields)
      .values({ workspaceId: target.id, entity: "account", label: PLAN_FIELD, type: "select", options: PLANS })
      .onConflictDoNothing();
    const [field] = await tx.select({ id: customFields.id, type: customFields.type }).from(customFields)
      .where(and(eq(customFields.workspaceId, target.id), eq(customFields.entity, "account"), eq(customFields.label, PLAN_FIELD)));

    // ponytail: a few statements per workspace, fine into the thousands.
    for (const ws of all) {
      const { id } = await linkAccount(tx, target.id, ws);
      const cents = arr && (ws.stripeCustomerId ? arr.get(ws.stripeCustomerId) ?? 0 : 0);
      await tx.update(accounts).set({
        since: ws.createdAt,
        renewalDate: cents ? ws.currentPeriodEnd : null,
        crmSyncedAt: new Date(),
        ...(field?.type === "select" ? { customValues: sql`${accounts.customValues} || ${JSON.stringify({ [field.id]: planLabel(ws) })}::jsonb` } : {}),
        // Revenue typed by hand wins (an Enterprise contract outside Stripe).
        ...(cents === null ? {} : {
          arrCents: sql`case when ${accounts.arrSource} = 'manual' and ${accounts.arrCents} > 0 then ${accounts.arrCents} else ${cents}::bigint end`,
          arrSource: sql`case when ${accounts.arrSource} = 'manual' and ${accounts.arrCents} > 0 then 'manual' else 'crm' end`,
        }),
      }).where(eq(accounts.id, id));
    }

    // Teammates who left, and workspaces that are gone: the person goes too,
    // unless they wrote something (their request keeps its author, unlinked).
    const ids = sql`array[${sql.join(all.map(w => sql`${w.id}`), sql`, `)}]::uuid[]`;
    const live = sql`select wu.id::text from workspace_users wu where wu.deactivated_at is null and wu.workspace_id = any(${ids})`;
    const left = sql`au.workspace_id = ${target.id} and au.external_crm_id is not null and au.external_crm_id not in (${live})`;
    await tx.execute(sql`delete from account_users au where ${left}
      and not exists (select 1 from items i where i.submitter_id = au.id)
      and not exists (select 1 from replies r where r.account_user_id = au.id)`);
    await tx.execute(sql`update account_users au set external_crm_id = null where ${left}`);

    await tx.execute(sql`update account_users au set email = wu.email from workspace_users wu
      where au.workspace_id = ${target.id} and au.external_crm_id = wu.id::text and au.email <> wu.email
        and not exists (select 1 from account_users x where x.workspace_id = ${target.id} and x.email = wu.email)`);
    // One person is one row, even in two workspaces: the first link stays.
    const people = (await tx.execute(sql`
      insert into account_users (workspace_id, account_id, email, name, role, initials, external_crm_id)
      select distinct on (wu.email) ${target.id}::uuid, a.id, wu.email, wu.name,
        case when wu.role = 'admin' then 'admin' else 'member' end, wu.initials, wu.id::text
      from workspace_users wu
      join accounts a on a.workspace_id = ${target.id} and a.external_crm_provider = ${CRUMB_PROVIDER} and a.external_crm_id = wu.workspace_id::text
      left join account_users au on au.workspace_id = ${target.id} and au.external_crm_id = wu.id::text
      where wu.deactivated_at is null and wu.workspace_id = any(${ids})
      order by wu.email, (au.id is null), wu.created_at
      on conflict (workspace_id, email) do update set
        external_crm_id = excluded.external_crm_id, account_id = excluded.account_id,
        name = excluded.name, role = excluded.role, initials = excluded.initials
      returning id`)) as unknown as unknown[];

    const gone = sql`a.workspace_id = ${target.id} and a.external_crm_provider = ${CRUMB_PROVIDER} and not (a.external_crm_id = any(${ids}::text[]))`;
    await tx.execute(sql`delete from accounts a where ${gone}
      and not exists (select 1 from items i where i.account_id = a.id)
      and not exists (select 1 from account_users au where au.account_id = a.id)`);
    await tx.execute(sql`update accounts a set external_crm_provider = null, external_crm_id = null, renewal_date = null,
      arr_cents = case when a.arr_source = 'crm' then 0 else a.arr_cents end where ${gone}`);
    return { accounts: all.length, people: people.length };
  });
}
