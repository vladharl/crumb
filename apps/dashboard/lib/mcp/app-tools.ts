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

// Crumb apps that sit beside a customer conversation in another tool and call
// these through REST v2. Each app gets the same two tools:
//   GET  /api/v2/<app>/requests  what this customer has asked for
//   POST /api/v2/<app>/feedback  log the conversation as a request, or add it to one
// Zendesk (integrations/zendesk): the ticket sidebar; customer = requester
// email + organization, link = the ticket.
// Outlook (public/addins/outlook): the reading pane; customer = sender email,
// link = the message's Outlook on the web link.
// Logged requests carry the app as source and the link, so the customer is
// never emailed by Crumb; the rep answers in their own tool.

const TICKET_URL = /^https:\/\/([a-z0-9][a-z0-9-]{0,62})\.zendesk\.com\/agent\/tickets\/(\d{1,12})$/;
// Outlook on the web read link (work: outlook.office.com / office365.com,
// personal: outlook.live.com). The id part is case-sensitive.
const MESSAGE_URL = /^https:\/\/outlook\.(office|office365|live)\.com\/mail\/deeplink\/read\/[A-Za-z0-9%_.-]{16,512}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

export function ticketUrl(v: unknown): string | null {
  const s = str(v)?.toLowerCase();
  return s && TICKET_URL.test(s) ? s : null;
}

export function messageUrl(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  const fixed = s.replace(/^https:\/\/OUTLOOK\.[A-Z0-9]+\.COM\//i, m => m.toLowerCase());
  return MESSAGE_URL.test(fixed) ? fixed : null;
}

// Any web page the browser extension is on: https only, no sign-in in the
// URL, no #fragment (it often holds a session's view state).
export function pageUrl(v: unknown): string | null {
  const s = str(v);
  if (!s || s.length > 2000) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    u.hash = "";
    return u.toString();
  } catch { return null; }
}

type AppSpec = {
  app: "zendesk" | "outlook" | "extension";
  who: string; // "requester"
  here: string; // "from_this_ticket"
  where: (link: string) => string; // for the internal note on an added request
  on: string; // "a Zendesk ticket"
  label: string; // "Zendesk"
  thing: string; // "ticket"
  link: (v: unknown) => string | null;
  linkHint: string;
  hasOrg: boolean;
  toolRequests: string;
  toolLog: string;
  linkArg: string; // "ticket_url"
  emailArg: string; // "requester_email"
  nameArg: string; // "requester_name"
};

const APPS: Record<AppSpec["app"], AppSpec> = {
  zendesk: { app: "zendesk", who: "requester", here: "from_this_ticket", where: l => `in Zendesk (${l})`, on: "a Zendesk ticket", label: "Zendesk", thing: "ticket", link: ticketUrl, linkHint: "https://<subdomain>.zendesk.com/agent/tickets/<id>", hasOrg: true,
    toolRequests: "zendesk_ticket_requests", toolLog: "zendesk_log_feedback", linkArg: "ticket_url", emailArg: "requester_email", nameArg: "requester_name" },
  outlook: { app: "outlook", who: "sender", here: "from_this_email", where: () => "in an email in Outlook", on: "an Outlook email", label: "Outlook", thing: "email", link: messageUrl, linkHint: "https://outlook.office.com/mail/deeplink/read/<id>", hasOrg: false,
    toolRequests: "outlook_sender_requests", toolLog: "outlook_log_feedback", linkArg: "message_url", emailArg: "sender_email", nameArg: "sender_name" },
  extension: { app: "extension", who: "customer", here: "from_this_page", where: l => `on ${l} (browser extension)`, on: "a web page", label: "the browser extension", thing: "page", link: pageUrl, linkHint: "https://… (the page the feedback is on)", hasOrg: true,
    toolRequests: "extension_customer_requests", toolLog: "extension_log_feedback", linkArg: "page_url", emailArg: "customer_email", nameArg: "customer_name" },
};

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

function appTools(a: AppSpec): ToolDef[] {
  const who = a.who;
  return [
  {
    name: a.toolRequests,
    description:
      `What the customer on ${a.on} has asked for, for the Crumb app in ${a.label}. Give the ${who}'s email${a.hasOrg ? " and organization" : ""}; ${a.linkArg} marks the requests already logged from this ${a.thing}. Each request has its status, how many accounts ask for it, ARR at stake (null when your role hides ARR) and a link.`,
    inputSchema: {
      type: "object",
      properties: {
        [a.emailArg]: { type: "string" },
        ...(a.hasOrg ? { organization: { type: "string", description: `The ${a.thing}'s ${a.label} organization name.` } } : {}),
        [a.linkArg]: { type: "string", description: a.linkHint },
      },
      additionalProperties: false,
    },
    async handler(args, ctx) {
      const showArr = can(await keyPerms(ctx), "arr.view");
      const email = str(args[a.emailArg])?.toLowerCase() ?? null;
      const org = a.hasOrg ? str(args.organization) : null;
      const link = a.link(args[a.linkArg]);
      if (!email && !org) throw new Error(`${who}_required`);
      const acct = await findAccount(ctx.workspaceId, email && EMAIL.test(email) ? email : null, org);

      // From this conversation (any account), and everything the account
      // asked for. A duplicate shows as the request it was merged into.
      const rows = await db
        .selectDistinct({
          id: sql<string>`COALESCE(${items.mergedIntoId}, ${items.id})`,
          fromLink: sql<boolean>`${link ? eq(items.sourceUrl, link) : sql`false`}`,
        })
        .from(items)
        .where(and(
          eq(items.workspaceId, ctx.workspaceId),
          or(acct ? eq(items.accountId, acct.id) : sql`false`, link ? eq(items.sourceUrl, link) : sql`false`),
        ));
      const fromLink = new Set(rows.filter(r => r.fromLink).map(r => r.id));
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
      const here = a.here;
      const requests = heads
        .sort((x, y) => Number(fromLink.has(y.id)) - Number(fromLink.has(x.id)) || +y.updated_at - +x.updated_at)
        .map(h => ({
          short_id: h.short_id,
          title: h.title,
          type: h.type,
          status: h.status,
          status_label: statusLabel(h.status),
          [here]: fromLink.has(h.id),
          accounts_asking: h.accounts_asking,
          arr_at_stake_usd: showArr ? Number(h.arr_at_stake) / 100 : null,
          url: origin ? `${origin}/thread/${h.short_id}` : null,
          updated_at: h.updated_at,
        }));
      return { account, requests };
    },
  },
  {
    name: a.toolLog,
    description:
      `Log ${a.on} as a customer request, for the Crumb app in ${a.label}. With add_to (a request id like FB-12) the ${a.thing} counts toward that request instead of starting a new one. The customer is not emailed about it; the rep follows up in ${a.label}.`,
    inputSchema: {
      type: "object",
      properties: {
        [a.linkArg]: { type: "string", description: a.linkHint },
        [a.emailArg]: { type: "string" },
        [a.nameArg]: { type: "string" },
        ...(a.hasOrg ? { organization: { type: "string" } } : {}),
        type: { type: "string", enum: ["bug", "idea", "question"] },
        title: { type: "string" },
        body: { type: "string" },
        add_to: { type: "string", description: `Request id to add this ${a.thing} to, like FB-12.` },
      },
      required: [a.linkArg, a.emailArg, "type", "title"],
      additionalProperties: false,
    },
    async handler(args, ctx) {
      if (ctx.role !== "admin" && ctx.role !== "pm") throw new Error("forbidden");
      const link = a.link(args[a.linkArg]) ?? (() => { throw new Error(`bad_${a.linkArg}`); })();
      const email = str(args[a.emailArg])?.toLowerCase() ?? "";
      const org = a.hasOrg ? str(args.organization) : null;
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
        // The extension may know only the company: one stand-in contact per
        // account, on a reserved domain that never receives mail.
        submitterEmail: EMAIL.test(email) || a.app !== "extension"
          ? email
          : `extension+${accountName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "customer"}@import.invalid`,
        submitterName: str(args[a.nameArg]) ?? undefined,
        type,
        title: str(args.title) ?? "",
        body: str(args.body) ?? undefined,
        source: a.app,
        sourceUrl: link,
        announce: !target,
        triage: !target,
        actorWorkspaceUserId: ctx.actorWorkspaceUserId,
      });
      if (!r.ok) throw new Error(r.error);

      if (target) {
        await db.update(items)
          .set({ mergedIntoId: target.id, mergedAt: new Date(), status: "duplicate" })
          .where(eq(items.id, r.itemId));
        const where = a.where(link);
        await db.insert(replies).values({ itemId: target.id, body: `Also raised ${where} by ${r.accountName}.`, internal: true });
      }
      const shortId = target?.shortId ?? r.shortId;
      const origin = ctx.origin ?? originFromHeaders(new Headers());
      return { ok: true, short_id: shortId, added_to_existing: !!target, account: r.accountName, url: origin ? `${origin}/thread/${shortId}` : null };
    },
  },
  ];
}

export const ZENDESK_TOOLS = appTools(APPS.zendesk);
export const OUTLOOK_TOOLS = appTools(APPS.outlook);
export const EXTENSION_TOOLS = appTools(APPS.extension);
