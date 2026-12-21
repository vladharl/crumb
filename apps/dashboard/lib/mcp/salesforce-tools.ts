import "server-only";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db, accounts, crmOpportunities, itemOpportunities, itemRecords, items, replies, workspaces } from "@crumb/db";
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

// Records tied to a request: the Case it came from and that Case's return
// orders. object is a Salesforce API name; ids are checked like any record id.
const OBJECT = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;
export type LinkedRecord = { object: string; id: string; label: string | null };
export function readRecords(v: unknown): LinkedRecord[] {
  if (!Array.isArray(v)) return [];
  const out: LinkedRecord[] = [];
  for (const r of v.slice(0, 20)) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const id = sfId(o.id);
    const object = typeof o.object === "string" && OBJECT.test(o.object) ? o.object : null;
    if (id && object) out.push({ object, id, label: str(o.label)?.slice(0, 80) ?? null });
  }
  return out;
}

async function linkRecords(workspaceId: string, itemId: string, records: LinkedRecord[], instanceUrl: string | null | undefined) {
  if (!records.length) return;
  const base = instanceUrl?.replace(/\/+$/, "");
  await db.insert(itemRecords).values(records.map(r => ({
    workspaceId, itemId, provider: "salesforce", object: r.object, recordId: r.id, label: r.label,
    url: base ? `${base}/lightning/r/${r.object}/${r.id}/view` : null,
  }))).onConflictDoNothing();
}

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
        sf_case_id: { type: "string", description: "Salesforce Case Id: the requests logged from or added to it come first." },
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
      const caseId = sfId(args.sf_case_id);
      const caseIds = caseId
        ? (await db.select({ id: itemRecords.itemId }).from(itemRecords).where(and(
            eq(itemRecords.workspaceId, ctx.workspaceId), eq(itemRecords.provider, "salesforce"),
            caseId.length === 18 ? eq(itemRecords.recordId, caseId) : sql`left(${itemRecords.recordId}, 15) = ${caseId}`,
          ))).map(r => r.id)
        : [];
      const onCase = new Set(caseIds);
      if (!family.length && !linkedIds.length && !caseIds.length) return { synced: true, requests: [] };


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
            caseIds.length ? inArray(items.id, caseIds) : sql`false`,
          ),
        ));
      // Each listed request: is it (or a duplicate merged into it) on this Case?
      const caseRows = caseIds.length
        ? await db.select({ id: sql<string>`COALESCE(${items.mergedIntoId}, ${items.id})` }).from(items).where(inArray(items.id, caseIds))
        : [];
      for (const r of caseRows) onCase.add(r.id);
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
          linked_to_case: onCase.has(h.id),
          accounts_asking: h.accounts_asking,
          arr_at_stake_usd: showArr ? Number(h.arr_at_stake) / 100 : null,
          url: origin ? `${origin}/thread/${h.short_id}` : null,
          updated_at: h.updated_at,
        }))
        .sort((a, b) => Number(b.linked_to_case) - Number(a.linked_to_case) || Number(b.linked_to_opportunity) - Number(a.linked_to_opportunity) || +b.updated_at - +a.updated_at);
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
        sf_case_number: { type: "string", description: "The Case number, when logged from a Case." },
        related_records: {
          type: "array",
          description: "Other records to tie to the request, like the Case's return orders: { object, id, label }.",
          items: { type: "object", properties: { object: { type: "string" }, id: { type: "string" }, label: { type: "string" } } },
        },
        add_to: { type: "string", description: "Request id to add this to, like FB-12, instead of starting a new one." },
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
      let target: { id: string; shortId: string } | null = null;
      const addTo = str(args.add_to)?.toUpperCase();
      if (addTo) {
        const [t] = await db.select({ id: items.id, shortId: items.shortId, mergedIntoId: items.mergedIntoId })
          .from(items).where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.shortId, addTo))).limit(1);
        if (!t) throw new Error("not_found");
        const canonical = t.mergedIntoId
          ? (await db.select({ id: items.id, shortId: items.shortId }).from(items).where(eq(items.id, t.mergedIntoId)).limit(1))[0]
          : t;
        target = canonical ? { id: canonical.id, shortId: canonical.shortId } : null;
      }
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
        announce: !target,
        triage: !target,
      });
      if (!r.ok) throw new Error(r.error);
      if (target) {
        await db.update(items).set({ mergedIntoId: target.id, mergedAt: new Date(), status: "duplicate" }).where(eq(items.id, r.itemId));
        await db.insert(replies).values({ itemId: target.id, body: `Also raised in Salesforce by ${acct.name}${str(args.sf_case_number) ? ` (Case ${str(args.sf_case_number)})` : ""}.`, internal: true });
      }
      const canonicalId = target?.id ?? r.itemId;
      // A Case (key prefix 500) and the records the rep sent with it.
      const records = readRecords(args.related_records);
      if (record?.startsWith("500")) records.unshift({ object: "Case", id: record, label: str(args.sf_case_number) ? `Case ${str(args.sf_case_number)}` : null });
      await linkRecords(ctx.workspaceId, canonicalId, records, ws?.instanceUrl);

      const oppId = sfId(args.sf_opportunity_id);
      const opp = oppId ? await syncedOpportunity(ctx.workspaceId, oppId) : null;
      if (opp) {
        await db.insert(itemOpportunities)
          .values({ workspaceId: ctx.workspaceId, itemId: canonicalId, opportunityId: opp.id, linkedBy: ctx.actorWorkspaceUserId, source: "salesforce" })
          .onConflictDoNothing();
      }
      const origin = ctx.origin ?? originFromHeaders(new Headers());
      return {
        ok: true,
        short_id: target?.shortId ?? r.shortId,
        added_to_existing: !!target,
        account: r.accountName,
        linked_to_opportunity: !!opp,
        url: origin ? `${origin}/thread/${target?.shortId ?? r.shortId}` : null,
      };
    },
  },
];
