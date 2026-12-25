import "server-only";
import { and, asc, desc, eq, ilike, or, sql } from "drizzle-orm";
import {
  db, items, accounts, accountUsers, replies, statusEvents, initiatives, workspaceUsers, workspaces,
} from "@crumb/db";
import type { ResolvedApiKey } from "@/lib/api-keys";
import {
  updateItemStatus, createItemReply, assignItemTo,
  ALLOWED_STATUSES, type Status, type VendorActor,
} from "@/lib/items/mutations";
import { composeItem, COMPOSE_ALLOWED_TYPES } from "@/lib/compose";
import { MCP_SOURCE } from "@/lib/feedback/source";
import { likeContains } from "@/lib/like";
import { itemsMatching } from "@/lib/search";
import { shippedAtSql } from "@/lib/roadmap";
import { can, may } from "@/lib/permissions";
import { keyPerms } from "@/lib/permissions-db";
import { SALESFORCE_TOOLS } from "./salesforce-tools";
import { EXTENSION_TOOLS, OUTLOOK_TOOLS, ZENDESK_TOOLS } from "./app-tools";
import { ALERT_READ_TOOLS, ALERT_WRITE_TOOLS } from "./alert-tools";
import { AUTOMATION_READ_TOOLS, AUTOMATION_WRITE_TOOLS } from "./automation-tools";
import { ANNOUNCE_READ_TOOLS, ANNOUNCE_WRITE_TOOLS } from "./announce-tools";
import { CUSTOMER_READ_TOOLS, CUSTOMER_WRITE_TOOLS } from "./customer-tools";
import { MAP_READ_TOOLS, MAP_WRITE_TOOLS } from "./map-tools";
import { REPORT_READ_TOOLS, REPORT_WRITE_TOOLS } from "./report-tools";
import { SETTINGS_READ_TOOLS, SETTINGS_WRITE_TOOLS } from "./settings-tools";
import { CONNECTION_READ_TOOLS, CONNECTION_WRITE_TOOLS } from "./connection-tools";
import { PRIVACY_READ_TOOLS, PRIVACY_WRITE_TOOLS } from "./privacy-tools";
import { TEAM_READ_TOOLS, TEAM_WRITE_TOOLS } from "./team-tools";
import { TOPIC_READ_TOOLS, TOPIC_WRITE_TOOLS } from "./topic-tools";
import { VIEW_READ_TOOLS, VIEW_WRITE_TOOLS } from "./view-tools";
import { WORK_READ_TOOLS, WORK_WRITE_TOOLS } from "./work-tools";
import { ROADMAP_READ_TOOLS, ROADMAP_WRITE_TOOLS } from "./roadmap-tools";
import { REQUEST_READ_TOOLS } from "./request-read-tools";
import { REQUEST_WRITE_TOOLS } from "./request-write-tools";
import { errorMessage } from "@/lib/action-error";

// MCP tool registry. Each tool is a JSON-RPC-callable function exposed to a
// connected AI client (Claude/Cursor) over the /api/mcp endpoint. Read tools
// query the workspace's feedback; write tools delegate to the shared cores in
// lib/items/mutations.ts so events + notifications fire exactly as they do from
// the dashboard. EVERY query is scoped to ctx.workspaceId — the key's tenant.

export type ToolCtx = ResolvedApiKey & { origin: string | null };

export type ToolDef = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>, ctx: ToolCtx) => Promise<unknown>;
};

const ITEM_TYPES = ["bug", "idea", "question"] as const;
const LIMIT_MAX = 200;

function actorOf(ctx: ToolCtx): VendorActor {
  return { workspaceId: ctx.workspaceId, actorWorkspaceUserId: ctx.actorWorkspaceUserId, role: ctx.role, perms: ctx.perms };
}

function clampLimit(v: unknown, fallback: number): number {
  const n = typeof v === "number" ? v : parseInt(String(v ?? ""), 10);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(Math.floor(n), LIMIT_MAX);
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

// Throwing surfaces as an MCP tool error (isError content) — the route catches it.
function fail(msg: string): never {
  throw new Error(msg);
}

// Unwrap a core mutation result, throwing its error code on failure.
function unwrap<T extends { ok: true } | { ok: false; error: string }>(r: T): Extract<T, { ok: true }> {
  if (!r.ok) fail(r.error);
  return r as Extract<T, { ok: true }>;
}

// Keyset pages for the capped list tools. `next_cursor` names the last row
// returned by its integer sort key and id; passing it back as `cursor` resumes
// strictly after that row, so rows created meanwhile can't shift or repeat a
// page. Opaque to clients: base64url of "<key>:<uuid>".
const CURSOR_RE = /^(-?\d{1,19}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

function readCursor(v: unknown): { key: string; id: string } | null {
  const raw = str(v);
  if (!raw) return null;
  const m = CURSOR_RE.exec(Buffer.from(raw, "base64url").toString("utf8"));
  return m ? { key: m[1]!, id: m[2]! } : fail("invalid_cursor");
}

// Callers fetch limit + 1 rows, so a full page knows whether more remain.
function page<T extends { _key: string; _id: string }>(rows: T[], limit: number) {
  const kept = rows.slice(0, limit);
  const last = kept[kept.length - 1];
  return {
    rows: kept.map(({ _key, _id, ...row }) => row),
    next_cursor: rows.length > limit && last ? Buffer.from(`${last._key}:${last._id}`).toString("base64url") : null,
  };
}

// Item sort key: created_at in integer microseconds, the precision Postgres
// stores. A JS Date keeps only milliseconds, so a cursor built from one would
// skip rows created later in the same millisecond.
const CREATED_US = sql`(extract(epoch from ${items.createdAt}) * 1000000)::bigint`;
const itemsAfter = (c: { key: string; id: string }) =>
  sql`(${CREATED_US}, ${items.id}) < (${c.key}::bigint, ${c.id}::uuid)`;

const CURSOR_PROP = { type: "string", description: "next_cursor from the previous call, to fetch the next page." };

const ADMIN_TOOLS = [...SETTINGS_WRITE_TOOLS, ...CONNECTION_WRITE_TOOLS, ...TEAM_WRITE_TOOLS, ...PRIVACY_READ_TOOLS, ...PRIVACY_WRITE_TOOLS];
/** The scope a tool needs: the read tools need read, those that change the workspace's settings, or read its security log or all of a person's data, need settings, the rest write. */
const WRITE_TOOLS = new Set(["update_item_status", "reply_to_item", "create_item", "assign_item", "salesforce_log_feedback", "zendesk_log_feedback", "outlook_log_feedback", "extension_log_feedback",
  ...[...REQUEST_WRITE_TOOLS, ...CUSTOMER_WRITE_TOOLS, ...ROADMAP_WRITE_TOOLS, ...MAP_WRITE_TOOLS, ...ANNOUNCE_WRITE_TOOLS, ...WORK_WRITE_TOOLS, ...REPORT_WRITE_TOOLS, ...VIEW_WRITE_TOOLS, ...TOPIC_WRITE_TOOLS, ...AUTOMATION_WRITE_TOOLS, ...ALERT_WRITE_TOOLS, ...ADMIN_TOOLS.filter(t => t.writes && !t.settings)].map(t => t.name)]);
const SETTINGS_TOOLS = new Set(ADMIN_TOOLS.filter(t => t.settings).map(t => t.name));
export const toolScope = (name: string): "read" | "write" | "settings" => (SETTINGS_TOOLS.has(name) ? "settings" : WRITE_TOOLS.has(name) ? "write" : "read");

// Made for the Crumb apps in Salesforce, Zendesk, Outlook and the browser, which
// call them over the REST API (lib/api-v2.ts). An assistant doesn't need them.
const APP_TOOLS: ToolDef[] = [...SALESFORCE_TOOLS, ...ZENDESK_TOOLS, ...OUTLOOK_TOOLS, ...EXTENSION_TOOLS];

export const TOOLS: ToolDef[] = [
  // ─── read ──────────────────────────────────────────────────
  {
    name: "list_items",
    description:
      "List feedback items in the workspace, newest first. Optionally filter by status, type, or account name. Returns short_id, title, type, status, account, and timestamps, plus next_cursor when more items remain (pass it back as cursor for the next page).",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: [...ALLOWED_STATUSES], description: "Filter by status." },
        type: { type: "string", enum: [...ITEM_TYPES], description: "Filter by item type." },
        account: { type: "string", description: "Exact account name to filter by." },
        limit: { type: "integer", description: "Max rows (default 50, max 200)." },
        cursor: CURSOR_PROP,
      },
      additionalProperties: false,
    },
    async handler(args, ctx) {
      const conds = [eq(items.workspaceId, ctx.workspaceId)];
      const status = str(args.status);
      if (status) conds.push(eq(items.status, status));
      const type = str(args.type);
      if (type) conds.push(eq(items.type, type));
      const account = str(args.account);
      if (account) conds.push(eq(accounts.name, account));
      const after = readCursor(args.cursor);
      if (after) conds.push(itemsAfter(after));
      const limit = clampLimit(args.limit, 50);

      const rows = await db
        .select({
          short_id: items.shortId,
          title: items.title,
          type: items.type,
          status: items.status,
          account: accounts.name,
          created_at: items.createdAt,
          updated_at: items.updatedAt,
          _key: sql<string>`${CREATED_US}::text`,
          _id: items.id,
        })
        .from(items)
        .innerJoin(accounts, eq(accounts.id, items.accountId))
        .where(and(...conds))
        .orderBy(desc(items.createdAt), desc(items.id))
        .limit(limit + 1);
      const p = page(rows, limit);
      return { count: p.rows.length, items: p.rows, next_cursor: p.next_cursor };
    },
  },
  {
    name: "search_items",
    description: "Search feedback items by any of their text: title, body, AI summary, translations, linked ticket key, account, requester name or email, assignee, initiative, tags, reply bodies and attachment names (case-insensitive substring; % and _ match literally). Returns matching items newest first, plus next_cursor when more remain (pass it back as cursor for the next page).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Text to search for." },
        limit: { type: "integer", description: "Max rows (default 25, max 200)." },
        cursor: CURSOR_PROP,
      },
      required: ["query"],
      additionalProperties: false,
    },
    async handler(args, ctx) {
      const q = str(args.query) ?? fail("query is required");
      const conds = [eq(items.workspaceId, ctx.workspaceId), itemsMatching(ctx.workspaceId, [q.replace(/\s+/g, " ")])];
      const after = readCursor(args.cursor);
      if (after) conds.push(itemsAfter(after));
      const limit = clampLimit(args.limit, 25);

      const rows = await db
        .select({
          short_id: items.shortId,
          title: items.title,
          type: items.type,
          status: items.status,
          account: accounts.name,
          created_at: items.createdAt,
          _key: sql<string>`${CREATED_US}::text`,
          _id: items.id,
        })
        .from(items)
        .innerJoin(accounts, eq(accounts.id, items.accountId))
        .where(and(...conds))
        .orderBy(desc(items.createdAt), desc(items.id))
        .limit(limit + 1);
      const p = page(rows, limit);
      return { count: p.rows.length, items: p.rows, next_cursor: p.next_cursor };
    },
  },
  {
    name: "get_item",
    description: "Fetch one feedback item by short_id with its full thread: the body, all replies (including internal notes), and the status timeline.",
    inputSchema: {
      type: "object",
      properties: { short_id: { type: "string", description: "The item short id, e.g. FB-42." } },
      required: ["short_id"],
      additionalProperties: false,
    },
    async handler(args, ctx) {
      const shortId = str(args.short_id) ?? fail("short_id is required");
      const [row] = await db
        .select({
          id: items.id,
          short_id: items.shortId,
          title: items.title,
          body: items.body,
          type: items.type,
          status: items.status,
          account: accounts.name,
          submitter: accountUsers.name,
          submitter_email: accountUsers.email,
          assignee: workspaceUsers.name,
          created_at: items.createdAt,
          updated_at: items.updatedAt,
        })
        .from(items)
        .innerJoin(accounts, eq(accounts.id, items.accountId))
        .innerJoin(accountUsers, eq(accountUsers.id, items.submitterId))
        .leftJoin(workspaceUsers, eq(workspaceUsers.id, items.assigneeId))
        .where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.shortId, shortId)))
        .limit(1);
      if (!row) fail("not_found");
      const { id: itemId, ...item } = row;

      const msgs = await db
        .select({
          body: replies.body,
          internal: replies.internal,
          vendor: workspaceUsers.name,
          customer: accountUsers.name,
          created_at: replies.createdAt,
        })
        .from(replies)
        .leftJoin(workspaceUsers, eq(workspaceUsers.id, replies.workspaceUserId))
        .leftJoin(accountUsers, eq(accountUsers.id, replies.accountUserId))
        .where(eq(replies.itemId, itemId))
        .orderBy(asc(replies.createdAt));

      const timeline = await db
        .select({
          from_status: statusEvents.fromStatus,
          to_status: statusEvents.toStatus,
          reason: statusEvents.reason,
          by: workspaceUsers.name,
          at: statusEvents.at,
        })
        .from(statusEvents)
        .leftJoin(workspaceUsers, eq(workspaceUsers.id, statusEvents.byWorkspaceUserId))
        .where(eq(statusEvents.itemId, itemId))
        .orderBy(asc(statusEvents.at));

      return {
        item,
        replies: msgs.map(m => ({
          author: m.vendor ?? m.customer ?? "—",
          kind: m.vendor ? "vendor" : "customer",
          internal: m.internal,
          body: m.body,
          created_at: m.created_at,
        })),
        timeline,
      };
    },
  },
  {
    name: "list_roadmap",
    description: "List the workspace's roadmap initiatives as the board shows them: the now / next / later columns in board order, shipped ones (newest first, whichever column they were in), and unscheduled ones. Returns name, status, description, visibility, and shipped_at for shipped ones.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async handler(_args, ctx) {
      const rows = await db
        .select({
          short_id: initiatives.shortId,
          name: initiatives.name,
          description: initiatives.description,
          status: initiatives.status,
          column: initiatives.roadmapColumn,
          is_public: initiatives.isPublic,
          shipped_at: shippedAtSql(),
        })
        .from(initiatives)
        .where(eq(initiatives.workspaceId, ctx.workspaceId))
        .orderBy(asc(initiatives.roadmapOrder), asc(initiatives.shortId));
      // Shipped is a status, not a column (lib/roadmap): a shipped initiative
      // is in Shipped whatever its column, as on the board.
      const live = rows.filter(r => r.status !== "shipped");
      const group = (col: string) => live.filter(r => r.column === col);
      const shipped = rows
        .filter(r => r.status === "shipped")
        .sort((a, b) => (b.shipped_at?.getTime() ?? 0) - (a.shipped_at?.getTime() ?? 0));
      return { now: group("now"), next: group("next"), later: group("later"), shipped, unscheduled: live.filter(r => !r.column) };
    },
  },
  {
    name: "list_accounts",
    description: "List customer accounts in the workspace with their ARR (US dollars) and start date, highest ARR first (when your role hides ARR, arr_usd is null and the order is oldest first), plus next_cursor when more remain (pass it back as cursor for the next page).",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", description: "Max rows (default 100, max 200)." },
        cursor: CURSOR_PROP,
      },
      additionalProperties: false,
    },
    async handler(args, ctx) {
      // arr_usd is null when the key's creator may not see ARR.
      const showArr = can(await keyPerms(ctx), "arr.view");
      const conds = [eq(accounts.workspaceId, ctx.workspaceId)];
      const after = readCursor(args.cursor);
      // Highest ARR first; oldest first when ARR is hidden, so the order
      // shows no revenue rank either.
      const sortKey = showArr ? sql`${accounts.arrCents}` : sql`(-extract(epoch from ${accounts.createdAt}) * 1000000)::bigint`;
      if (after) conds.push(sql`(${sortKey}, ${accounts.id}) < (${after.key}::bigint, ${after.id}::uuid)`);
      const limit = clampLimit(args.limit, 100);

      const rows = await db
        .select({
          name: accounts.name,
          arr_cents: accounts.arrCents,
          since: accounts.since,
          _key: sql<string>`${sortKey}::text`,
          _id: accounts.id,
        })
        .from(accounts)
        .where(and(...conds))
        .orderBy(desc(sortKey), desc(accounts.id))
        .limit(limit + 1);
      const p = page(rows, limit);
      return {
        count: p.rows.length,
        accounts: p.rows.map(r => ({ name: r.name, arr_usd: showArr ? r.arr_cents / 100 : null, since: r.since })),
        next_cursor: p.next_cursor,
      };
    },
  },

  // ─── write (require admin/pm — enforced in the cores) ──────
  {
    name: "update_item_status",
    description:
      "Change a feedback item's status. Allowed: open, review, planned, progress, shipped, declined, deferred, duplicate. A reason is required for declined, deferred and duplicate, and for planned when the workspace keeps a decision log. Fires webhooks just like the dashboard. Only planned, progress, shipped, declined (won't ship) and deferred (set aside) email the submitter, and only when they can be emailed: they submitted through the widget, have an address, haven't opted out, and the workspace has email delivery set up. Customers whose requests were merged into this item get that status email too, on the same terms but without the reason. `emailed` in the result says whether the submitter's email actually went out, and `merged_emailed` how many of those other customers were emailed.",
    inputSchema: {
      type: "object",
      properties: {
        short_id: { type: "string", description: "The item short id, e.g. FB-42." },
        status: { type: "string", enum: [...ALLOWED_STATUSES] },
        reason: { type: "string", description: "Required for declined, deferred and duplicate, and for planned when the workspace keeps a decision log." },
      },
      required: ["short_id", "status"],
      additionalProperties: false,
    },
    async handler(args, ctx) {
      const shortId = str(args.short_id) ?? fail("short_id is required");
      const status = str(args.status) ?? fail("status is required");
      const r = unwrap(await updateItemStatus(actorOf(ctx), {
        itemShortId: shortId,
        status: status as Status,
        reason: str(args.reason) ?? undefined,
        origin: ctx.origin,
      }));
      return { ok: true, short_id: shortId, status, emailed: r.emailed, merged_emailed: r.mergedEmailed };
    },
  },
  {
    name: "reply_to_item",
    description:
      "Post a reply on a feedback item. By default it's a customer-facing reply: it fires webhooks, and emails the submitter only when they can be emailed (they submitted through the widget, have an address, haven't opted out, and the workspace has email delivery set up). `emailed` in the result says whether that email actually went out. Set internal=true for a private team note, which never emails.",
    inputSchema: {
      type: "object",
      properties: {
        short_id: { type: "string" },
        body: { type: "string" },
        internal: { type: "boolean", description: "Private team note (default false)." },
      },
      required: ["short_id", "body"],
      additionalProperties: false,
    },
    async handler(args, ctx) {
      const shortId = str(args.short_id) ?? fail("short_id is required");
      const body = str(args.body) ?? fail("body is required");
      const r = unwrap(await createItemReply(actorOf(ctx), {
        itemShortId: shortId,
        body,
        internal: args.internal === true,
        origin: ctx.origin,
      }));
      return { ok: true, short_id: shortId, reply_id: r.replyId, internal: args.internal === true, emailed: r.emailed };
    },
  },
  {
    name: "create_item",
    description:
      "Create a feedback item on behalf of a customer. Upserts the account + submitter by name/email. Type must be bug, idea, or question.",
    inputSchema: {
      type: "object",
      properties: {
        account: { type: "string", description: "Customer account name." },
        submitter_email: { type: "string", description: "Submitter's email." },
        type: { type: "string", enum: [...ITEM_TYPES] },
        title: { type: "string" },
        body: { type: "string" },
        submitter_name: { type: "string" },
      },
      required: ["account", "submitter_email", "type", "title"],
      additionalProperties: false,
    },
    async handler(args, ctx) {
      const account = str(args.account) ?? fail("account is required");
      const submitterEmail = str(args.submitter_email) ?? fail("submitter_email is required");
      const type = str(args.type) ?? fail("type is required");
      const title = str(args.title) ?? fail("title is required");
      if (!COMPOSE_ALLOWED_TYPES.has(type)) fail("bad_type");
      // Manage gate: creating items is a write — viewers can't.
      if (!may(ctx, "requests.edit")) fail("forbidden");

      const [ws] = await db
        .select({ id: workspaces.id, planId: workspaces.planId, subscriptionStatus: workspaces.subscriptionStatus, trialEndsAt: workspaces.trialEndsAt })
        .from(workspaces)
        .where(eq(workspaces.id, ctx.workspaceId))
        .limit(1);

      const r = unwrap(await composeItem({
        workspaceId: ctx.workspaceId,
        accountName: account,
        submitterEmail,
        submitterName: str(args.submitter_name) ?? undefined,
        type,
        title,
        body: str(args.body) ?? undefined,
        workspace: ws ?? undefined,
        // The customer never opted into Crumb's loop here: don't auto-email them.
        source: MCP_SOURCE,
        // The key's owner logged it: their Trail entry, and no alert to themselves.
        actorWorkspaceUserId: ctx.actorWorkspaceUserId,
      }));
      return { ok: true, short_id: r.shortId, account: r.accountName };
    },
  },
  {
    name: "assign_item",
    description:
      "Assign a feedback item to a workspace teammate by email, or unassign it. Omit assignee_email (or pass it empty) to unassign.",
    inputSchema: {
      type: "object",
      properties: {
        short_id: { type: "string" },
        assignee_email: { type: "string", description: "Teammate email, or omit to unassign." },
      },
      required: ["short_id"],
      additionalProperties: false,
    },
    async handler(args, ctx) {
      const shortId = str(args.short_id) ?? fail("short_id is required");
      let assigneeId: string | null = null;
      const email = str(args.assignee_email);
      if (email) {
        const [m] = await db
          .select({ id: workspaceUsers.id })
          .from(workspaceUsers)
          .where(and(eq(workspaceUsers.workspaceId, ctx.workspaceId), eq(workspaceUsers.email, email.toLowerCase())))
          .limit(1);
        if (!m) fail("assignee_not_found");
        assigneeId = m.id;
      }
      unwrap(await assignItemTo(actorOf(ctx), { itemShortId: shortId, assigneeId }));
      return { ok: true, short_id: shortId, assignee_email: email ?? null };
    },
  },
  ...REQUEST_READ_TOOLS,
  ...REQUEST_WRITE_TOOLS,
  ...CUSTOMER_READ_TOOLS,
  ...CUSTOMER_WRITE_TOOLS,
  ...ROADMAP_READ_TOOLS,
  ...ROADMAP_WRITE_TOOLS,
  ...MAP_READ_TOOLS,
  ...MAP_WRITE_TOOLS,
  ...ANNOUNCE_READ_TOOLS,
  ...ANNOUNCE_WRITE_TOOLS,
  ...WORK_READ_TOOLS,
  ...WORK_WRITE_TOOLS,
  ...REPORT_READ_TOOLS,
  ...REPORT_WRITE_TOOLS,
  ...VIEW_READ_TOOLS,
  ...VIEW_WRITE_TOOLS,
  ...TOPIC_READ_TOOLS,
  ...TOPIC_WRITE_TOOLS,
  ...AUTOMATION_READ_TOOLS,
  ...AUTOMATION_WRITE_TOOLS,
  ...ALERT_READ_TOOLS,
  ...ALERT_WRITE_TOOLS,
  ...SETTINGS_READ_TOOLS,
  ...SETTINGS_WRITE_TOOLS,
  ...CONNECTION_READ_TOOLS,
  ...CONNECTION_WRITE_TOOLS,
  ...TEAM_READ_TOOLS,
  ...TEAM_WRITE_TOOLS,
  ...PRIVACY_READ_TOOLS,
  ...PRIVACY_WRITE_TOOLS,
  ...APP_TOOLS,
];

/** What an AI assistant sees in tools/list. */
export const ASSISTANT_TOOLS = TOOLS.filter(t => !APP_TOOLS.includes(t));

// OpenAI reviews the exact tools ChatGPT is offered, so ChatGPT keeps the nine
// it was sent. Once the listing is approved, send the new ones for review
// and drop this.
const CHATGPT_TOOLS = new Set(["list_items", "search_items", "get_item", "list_roadmap", "list_accounts", "update_item_status", "reply_to_item", "create_item", "assign_item"]);
export const assistantTools = (key: Pick<ResolvedApiKey, "chatgpt">): ToolDef[] =>
  key.chatgpt ? ASSISTANT_TOOLS.filter(t => CHATGPT_TOOLS.has(t.name)) : ASSISTANT_TOOLS;

/** What a connection without the settings scope is told. */
export const SETTINGS_SCOPE_HELP = "forbidden: this connection can't change settings. Connect Crumb again to allow it, or use an API key with Full admin access.";

// The codes stay first, as the docs list them. The sentence tells the
// assistant what to do about it.
const ERROR_HELP: Record<string, string> = {
  forbidden: "This person's role can't do that. They can ask for access under Settings, Team & roles.",
  not_found: "No request with that short_id in this workspace. Use search_items or list_items to find it.",
  bad_status: `Use one of: ${[...ALLOWED_STATUSES].join(", ")}.`,
  reason_required: "Pass a reason: declined, deferred and duplicate need one, and so does planned when the workspace keeps a decision log.",
  invalid_cursor: "Pass next_cursor from the previous call unchanged, or leave cursor out to start again.",
  assignee_not_found: "No teammate in this workspace has that email.",
  bad_type: "type must be bug, idea or question.",
  empty: "body can't be empty.",
};
// Other codes get the words the app's own pages show for them.
export const explainToolError = (code: string): string => {
  const help = ERROR_HELP[code] ?? (/^[a-z_]+$/.test(code) && errorMessage(code) !== errorMessage(null) ? errorMessage(code) : null);
  return help ? `${code}: ${help}` : code;
};
