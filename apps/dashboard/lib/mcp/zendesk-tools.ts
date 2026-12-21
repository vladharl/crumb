import "server-only";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db, accounts, accountUsers, items, replies } from "@crumb/db";
import { statusLabel } from "@crumb/ui";
import { buildMatchIndex, emailDomain, FREE_MAIL, matchAccount } from "@/lib/account-match";
import { composeItem, COMPOSE_ALLOWED_TYPES } from "@/lib/compose";
import { can } from "@/lib/permissions";
import { keyPerms } from "@/lib/permissions-db";
import { originFromHeaders } from "@/lib/origin";
import type { ToolDef } from "./tools";

// The Crumb app for Zendesk (integrations/zendesk) runs in the ticket
// sidebar and calls these through REST v2:
//   GET  /api/v2/zendesk/requests  what this ticket's customer has asked for
//   POST /api/v2/zendesk/feedback  log the ticket as a request, or add it to one
// The customer is named by the ticket's requester email and organization.
// Logged requests carry source "zendesk" and the ticket link, so the
// customer is never emailed by Crumb; the agent answers in Zendesk.

const TICKET_URL = /^https:\/\/([a-z0-9][a-z0-9-]{0,62})\.zendesk\.com\/agent\/tickets\/(\d{1,12})$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

export function ticketUrl(v: unknown): string | null {
  const s = str(v)?.toLowerCase();
  return s && TICKET_URL.test(s) ? s : null;
}

// The Crumb account a ticket belongs to: the requester's email, their
// company domain, then the Zendesk organization name.
async function findAccount(workspaceId: string, email: string | null, org: string | null) {
  const [rows, people] = await Promise.all([
    db.select({ id: accounts.id, name: accounts.name }).from(accounts).where(eq(accounts.workspaceId, workspaceId)),
    db.select({ accountId: accountUsers.accountId, email: accountUsers.email }).from(accountUsers).where(eq(accountUsers.workspaceId, workspaceId)),
  ]);
  const m = matchAccount(buildMatchIndex(rows, people), { email, name: org });
  return m ? rows.find(r => r.id === m.accountId) ?? null : null;
}

// A name for a new account when nothing matched: the organization, else the
// requester's company domain ("acme" of ana@acme.com). Free mail has none.
export function newAccountName(email: string | null, org: string | null): string | null {
  if (org) return org;
  const d = emailDomain(email);
  if (!d || FREE_MAIL.has(d)) return null;
  const root = d.split(".")[0]!;
  return root.charAt(0).toUpperCase() + root.slice(1);
}

export const ZENDESK_TOOLS: ToolDef[] = [
  {
    name: "zendesk_ticket_requests",
    description:
      "What a Zendesk ticket's customer has asked for, for the Crumb app in Zendesk. Give the requester's email and organization; ticket_url marks the requests already logged from this ticket. Each request has its status, how many accounts ask for it, ARR at stake (null when your role hides ARR) and a link.",
    inputSchema: {
      type: "object",
      properties: {
        requester_email: { type: "string" },
        organization: { type: "string", description: "The ticket's Zendesk organization name." },
        ticket_url: { type: "string", description: "https://<subdomain>.zendesk.com/agent/tickets/<id>" },
      },
      additionalProperties: false,
    },
    async handler(args, ctx) {
      const showArr = can(await keyPerms(ctx), "arr.view");
      const email = str(args.requester_email)?.toLowerCase() ?? null;
      const org = str(args.organization);
      const ticket = ticketUrl(args.ticket_url);
      if (!email && !org) throw new Error("requester_required");
      const acct = await findAccount(ctx.workspaceId, email && EMAIL.test(email) ? email : null, org);

      // From this ticket (any account), and everything the account asked for.
      // A duplicate shows as the request it was merged into.
      const rows = await db
        .selectDistinct({
          id: sql<string>`COALESCE(${items.mergedIntoId}, ${items.id})`,
          fromTicket: sql<boolean>`${ticket ? eq(items.sourceUrl, ticket) : sql`false`}`,
        })
        .from(items)
        .where(and(
          eq(items.workspaceId, ctx.workspaceId),
          or(acct ? eq(items.accountId, acct.id) : sql`false`, ticket ? eq(items.sourceUrl, ticket) : sql`false`),
        ));
      const fromTicket = new Set(rows.filter(r => r.fromTicket).map(r => r.id));
      const ids = [...new Set(rows.map(r => r.id))];
      const account = acct ? { name: acct.name, matched: true } : { name: newAccountName(email, org), matched: false };
      if (!ids.length) return { account, requests: [] };

      const heads = await db
        .select({
          id: items.id, short_id: items.shortId, title: items.title, type: items.type, status: items.status, updated_at: items.updatedAt,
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
          from_this_ticket: fromTicket.has(h.id),
          accounts_asking: h.accounts_asking,
          arr_at_stake_usd: showArr ? Number(h.arr_at_stake) / 100 : null,
          url: origin ? `${origin}/thread/${h.short_id}` : null,
          updated_at: h.updated_at,
        }))
        .sort((a, b) => Number(b.from_this_ticket) - Number(a.from_this_ticket) || +b.updated_at - +a.updated_at);
      return { account, requests };
    },
  },
  {
    name: "zendesk_log_feedback",
    description:
      "Log a Zendesk ticket as a customer request, for the Crumb app in Zendesk. With add_to (a request id like FB-12) the ticket counts toward that request instead of starting a new one. The customer is not emailed about it; the agent follows up in Zendesk.",
    inputSchema: {
      type: "object",
      properties: {
        ticket_url: { type: "string", description: "https://<subdomain>.zendesk.com/agent/tickets/<id>" },
        requester_email: { type: "string" },
        requester_name: { type: "string" },
        organization: { type: "string" },
        type: { type: "string", enum: ["bug", "idea", "question"] },
        title: { type: "string" },
        body: { type: "string" },
        add_to: { type: "string", description: "Request id to add this ticket to, like FB-12." },
      },
      required: ["ticket_url", "requester_email", "type", "title"],
      additionalProperties: false,
    },
    async handler(args, ctx) {
      if (ctx.role !== "admin" && ctx.role !== "pm") throw new Error("forbidden");
      const ticket = ticketUrl(args.ticket_url) ?? (() => { throw new Error("bad_ticket_url"); })();
      const email = str(args.requester_email)?.toLowerCase() ?? "";
      const org = str(args.organization);
      const type = str(args.type);
      if (!type || !COMPOSE_ALLOWED_TYPES.has(type)) throw new Error("bad_type");

      let target: { id: string; shortId: string } | null = null;
      const addTo = str(args.add_to)?.toUpperCase();
      if (addTo) {
        const [t] = await db.select({ id: items.id, shortId: items.shortId, mergedIntoId: items.mergedIntoId })
          .from(items).where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.shortId, addTo))).limit(1);
        if (!t) throw new Error("not_found");
        // Adding to a duplicate adds to the request it was merged into.
        const canonical = t.mergedIntoId
          ? (await db.select({ id: items.id, shortId: items.shortId }).from(items).where(eq(items.id, t.mergedIntoId)).limit(1))[0]
          : t;
        target = canonical ? { id: canonical.id, shortId: canonical.shortId } : null;
      }

      const acct = await findAccount(ctx.workspaceId, EMAIL.test(email) ? email : null, org);
      const accountName = acct?.name ?? newAccountName(email, org);
      if (!accountName) throw new Error("account_required");

      const r = await composeItem({
        workspaceId: ctx.workspaceId,
        accountName,
        submitterEmail: email,
        submitterName: str(args.requester_name) ?? undefined,
        type,
        title: str(args.title) ?? "",
        body: str(args.body) ?? undefined,
        source: "zendesk",
        sourceUrl: ticket,
        announce: !target,
        triage: !target,
        actorWorkspaceUserId: ctx.actorWorkspaceUserId,
      });
      if (!r.ok) throw new Error(r.error);

      if (target) {
        await db.update(items)
          .set({ mergedIntoId: target.id, mergedAt: new Date(), status: "duplicate" })
          .where(eq(items.id, r.itemId));
        await db.insert(replies).values({ itemId: target.id, body: `Also raised in Zendesk (${ticket}) by ${r.accountName}.`, internal: true });
      }
      const shortId = target?.shortId ?? r.shortId;
      const origin = ctx.origin ?? originFromHeaders(new Headers());
      return { ok: true, short_id: shortId, added_to_existing: !!target, account: r.accountName, url: origin ? `${origin}/thread/${shortId}` : null };
    },
  },
];
