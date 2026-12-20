import "server-only";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db, accounts, crmOpportunities, itemOpportunities, items, workspaces } from "@crumb/db";
import { statusLabel } from "@crumb/ui";
import { composeItem, COMPOSE_ALLOWED_TYPES } from "@/lib/compose";
import { SALESFORCE_SOURCE } from "@/lib/feedback/source";
import { can } from "@/lib/permissions";
import { keyPerms } from "@/lib/permissions-db";
import { originFromHeaders } from "@/lib/origin";
import type { ToolDef } from "./tools";

// The Crumb app for Salesforce calls these two tools through REST v2
// (GET /api/v2/salesforce/requests, POST /api/v2/salesforce/feedback) from a
// Lightning component on Account, Opportunity and Case. Records are named by
// their Salesforce ids; Crumb finds the account the two-way sync linked.

const SF_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;
const sfId = (v: unknown) => (typeof v === "string" && SF_ID.test(v.trim()) ? v.trim() : null);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
// Salesforce sends 18-character ids; a 15-character one matches its prefix.
const idMatch = (col: typeof accounts.externalCrmId | typeof crmOpportunities.externalId, id: string) =>
  id.length === 18 ? eq(col, id) : sql`left(${col}, 15) = ${id}`;

async function syncedAccount(workspaceId: string, id: string) {
  const [a] = await db
    .select({ id: accounts.id, name: accounts.name })
    .from(accounts)
    .where(and(eq(accounts.workspaceId, workspaceId), eq(accounts.externalCrmProvider, "salesforce"), idMatch(accounts.externalCrmId, id)))
    .limit(1);
  return a ?? null;
}

async function syncedOpportunity(workspaceId: string, id: string) {
  const [o] = await db
    .select({ id: crmOpportunities.id, accountId: crmOpportunities.accountId })
    .from(crmOpportunities)
    .where(and(eq(crmOpportunities.workspaceId, workspaceId), eq(crmOpportunities.provider, "salesforce"), idMatch(crmOpportunities.externalId, id)))
    .limit(1);
  return o ?? null;
}

export const SALESFORCE_TOOLS: ToolDef[] = [
  {
    name: "salesforce_record_requests",
    description:
      "The requests behind a Salesforce record, for the Crumb app in Salesforce. Give sf_account_id for an Account (its child accounts included) or sf_opportunity_id for an Opportunity (the requests linked to it first, then the rest from its account). Each request has its status, how many accounts ask for it, ARR at stake (null when your role hides ARR) and a link.",
    inputSchema: {
      type: "object",
      properties: {
        sf_account_id: { type: "string", description: "Salesforce Account Id (15 or 18 characters)." },
        sf_opportunity_id: { type: "string", description: "Salesforce Opportunity Id." },
      },
      additionalProperties: false,
    },
    async handler(args, ctx) {
      const showArr = can(await keyPerms(ctx), "arr.view");
      const oppId = sfId(args.sf_opportunity_id);
      const opp = oppId ? await syncedOpportunity(ctx.workspaceId, oppId) : null;
      const acctId = sfId(args.sf_account_id);
      const acct = acctId ? await syncedAccount(ctx.workspaceId, acctId) : null;
      const accountId = acct?.id ?? opp?.accountId ?? null;
      if (!opp && !accountId) {
        if (!oppId && !acctId) throw new Error("sf_record_id_required");
        return { synced: false, requests: [] };
      }

      // The account and its children: a request from a subsidiary shows on the parent.
      const family = accountId
        ? (await db.select({ id: accounts.id }).from(accounts)
            .where(and(eq(accounts.workspaceId, ctx.workspaceId), or(eq(accounts.id, accountId), eq(accounts.parentAccountId, accountId)))))
            .map(a => a.id)
        : [];
      const linkedIds = opp
        ? (await db.select({ id: itemOpportunities.itemId }).from(itemOpportunities).where(eq(itemOpportunities.opportunityId, opp.id))).map(r => r.id)
        : [];
      if (!family.length && !linkedIds.length) return { synced: true, requests: [] };

      // A duplicate shows as the request it was merged into.
      const rows = await db
        .selectDistinct({
          id: sql<string>`COALESCE(${items.mergedIntoId}, ${items.id})`,
          linked: sql<boolean>`${linkedIds.length ? inArray(items.id, linkedIds) : sql`false`}`,
        })
        .from(items)
        .where(and(
          eq(items.workspaceId, ctx.workspaceId),
          or(
            family.length ? inArray(items.accountId, family) : sql`false`,
            linkedIds.length ? inArray(items.id, linkedIds) : sql`false`,
          ),
        ));
      const linked = new Set(rows.filter(r => r.linked).map(r => r.id));
      const ids = [...new Set(rows.map(r => r.id))];
      if (!ids.length) return { synced: true, requests: [] };

      const heads = await db
        .select({
          id: items.id,
          short_id: items.shortId,
          title: items.title,
          type: items.type,
          status: items.status,
          updated_at: items.updatedAt,
          accounts_asking: sql<number>`(SELECT COUNT(DISTINCT g.account_id)::int FROM items g WHERE g.id = items.id OR g.merged_into_id = items.id)`,
          arr_at_stake: sql<string>`(
            SELECT COALESCE(SUM(a.arr_cents), 0)::bigint FROM accounts a
            WHERE a.id IN (SELECT g.account_id FROM items g WHERE g.id = items.id OR g.merged_into_id = items.id)
          )`,
        })
        .from(items)
        .where(inArray(items.id, ids));
      const origin = ctx.origin ?? originFromHeaders(new Headers());
      const requests = heads
        .map(h => ({
          short_id: h.short_id,
          title: h.title,
          type: h.type,
          status: h.status,
          status_label: statusLabel(h.status),
          linked_to_opportunity: linked.has(h.id),
          accounts_asking: h.accounts_asking,
          arr_at_stake_usd: showArr ? Number(h.arr_at_stake) / 100 : null,
          url: origin ? `${origin}/thread/${h.short_id}` : null,
          updated_at: h.updated_at,
        }))
        .sort((a, b) => Number(b.linked_to_opportunity) - Number(a.linked_to_opportunity) || +b.updated_at - +a.updated_at);
      return { synced: true, requests };
    },
  },
  {
    name: "salesforce_log_feedback",
    description:
      "Log a customer request from a Salesforce record, for the Crumb app in Salesforce. Give the record's sf_account_id (Account, or the Opportunity's or Case's account), and sf_opportunity_id when logged from an Opportunity: the request is then linked to that deal. The customer is not emailed about it; the rep follows up in Salesforce.",
    inputSchema: {
      type: "object",
      properties: {
        sf_account_id: { type: "string", description: "Salesforce Account Id the request is from." },
        sf_opportunity_id: { type: "string", description: "Salesforce Opportunity Id, to link the request to the deal." },
        sf_record_id: { type: "string", description: "The record it was logged from (Account, Opportunity or Case), for the link back." },
        contact_email: { type: "string", description: "The customer contact's email." },
        contact_name: { type: "string" },
        type: { type: "string", enum: ["bug", "idea", "question"] },
        title: { type: "string" },
        body: { type: "string" },
      },
      required: ["sf_account_id", "contact_email", "type", "title"],
      additionalProperties: false,
    },
    async handler(args, ctx) {
      if (ctx.role !== "admin" && ctx.role !== "pm") throw new Error("forbidden");
      const acctId = sfId(args.sf_account_id) ?? (() => { throw new Error("sf_record_id_required"); })();
      const type = str(args.type);
      if (!type || !COMPOSE_ALLOWED_TYPES.has(type)) throw new Error("bad_type");
      const acct = await syncedAccount(ctx.workspaceId, acctId);
      // Not synced yet: the next hourly sync brings it in, then logging works.
      if (!acct) throw new Error("account_not_synced");

      const [ws] = await db
        .select({ id: workspaces.id, planId: workspaces.planId, subscriptionStatus: workspaces.subscriptionStatus, instanceUrl: workspaces.salesforceInstanceUrl })
        .from(workspaces)
        .where(eq(workspaces.id, ctx.workspaceId))
        .limit(1);
      const record = sfId(args.sf_record_id);
      const r = await composeItem({
        workspaceId: ctx.workspaceId,
        accountName: acct.name,
        submitterEmail: str(args.contact_email) ?? "",
        submitterName: str(args.contact_name) ?? undefined,
        type,
        title: str(args.title) ?? "",
        body: str(args.body) ?? undefined,
        workspace: ws,
        source: SALESFORCE_SOURCE,
        sourceUrl: record && ws?.instanceUrl ? `${ws.instanceUrl.replace(/\/+$/, "")}/lightning/r/${record}/view` : null,
        actorWorkspaceUserId: ctx.actorWorkspaceUserId,
      });
      if (!r.ok) throw new Error(r.error);

      const oppId = sfId(args.sf_opportunity_id);
      const opp = oppId ? await syncedOpportunity(ctx.workspaceId, oppId) : null;
      if (opp) {
        await db.insert(itemOpportunities)
          .values({ workspaceId: ctx.workspaceId, itemId: r.itemId, opportunityId: opp.id, linkedBy: ctx.actorWorkspaceUserId, source: "salesforce" })
          .onConflictDoNothing();
      }
      const origin = ctx.origin ?? originFromHeaders(new Headers());
      return {
        ok: true,
        short_id: r.shortId,
        account: r.accountName,
        linked_to_opportunity: !!opp,
        url: origin ? `${origin}/thread/${r.shortId}` : null,
      };
    },
  },
];
