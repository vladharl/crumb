import "server-only";
import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { changelogEntries, db, initiatives, initiativeSuggestions, items, productAreas } from "@crumb/db";
import { setItemArea } from "@/app/(app)/areas/actions";
import { loadFeedback, loadHeader, loadImpact } from "@/app/(app)/initiatives/[id]/load";
import {
  acceptSuggestion, bulkSetInitiative, clusterItems, createInitiative, dismissSuggestion, moveInitiative, reorderInitiatives,
  setInitiativePublic, updateInitiative,
} from "@/app/(app)/initiatives/actions";
import { loadBoard } from "@/app/(app)/initiatives/load";
import type { Session } from "@/lib/auth";
import type { Audience } from "@/lib/changelog";
import { can, may } from "@/lib/permissions";
import { cleanPromise } from "@/lib/promise";
import { followerCountSql } from "@/lib/roadmap";
import { CONFIDENCE, cleanQuarter } from "@/lib/roadmap-timeline";
import { active } from "@/lib/views/query";
import { compare, passes, readRoadmap, roadmapFields, SORTS as BOARD_SORTS, type GroupBy, type RoadmapLists, type RoadmapView, type Sort } from "@/lib/views/roadmap";
import { appTool, bad, findItems, findTeammate, ok, text, usd, type Args } from "./app-session";
import { findArea } from "./map-tools";
import { readCond } from "./request-read-tools";
import { findView } from "./views";

// The roadmap: its items, where they stand, and the requests behind them.
// Only move_roadmap_item can email anyone, and it asks first.

const UUID = /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const ITEM = { type: "string", description: "The roadmap item's short id (IN-3) or name." };
const COLUMNS = ["now", "next", "later", "unscheduled"] as const;
const COLUMN = { type: "string", enum: COLUMNS };
const STATUSES = ["open", "in_progress", "shipped", "parked"] as const;
const FB_IDS = { type: "array", items: { type: "string" }, maxItems: 50, description: "Requests like FB-12, up to 50." };
const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

const editor = ({ user }: Session) => { if (!may(user, "roadmap.edit")) bad("Your role can't change the roadmap."); };

export async function findRoadmapItem({ workspace }: Session, who: unknown) {
  const q = text(who) ?? bad("item is required");
  const rows = await db.select({
    id: initiatives.id, shortId: initiatives.shortId, name: initiatives.name, status: initiatives.status,
    column: initiatives.roadmapColumn, isPublic: initiatives.isPublic, followers: followerCountSql(),
  }).from(initiatives).where(and(eq(initiatives.workspaceId, workspace.id),
    UUID.test(q) ? eq(initiatives.id, q) : /^IN-\d+$/i.test(q) ? eq(initiatives.shortId, q.toUpperCase()) : sql`lower(${initiatives.name}) = lower(${q})`))
    .orderBy(asc(initiatives.seq)).limit(5);
  if (rows.length > 1) bad(`${rows.length} roadmap items are named "${q}". Pass one of these: ${rows.map(r => r.shortId).join(", ")}.`);
  return rows[0] ?? bad(`No roadmap item "${q}". list_roadmap_items has them.`);
}

/** Who publishing an announcement emails, in an assistant's words. */
export const audienceOut = (a: Audience | null) => ({
  emails_people: a?.emailOn ? a.reach : 0, emails_public_followers: a?.emailOn ? a.followers : 0,
  already_heard: a?.alreadyHeard ?? 0, cannot_be_emailed: a?.skipped.count ?? 0, open_requests: a?.openItems ?? 0,
  ...(a && !a.emailOn ? { note: "Email isn't set up on this Crumb, so publishing emails nobody." } : {}),
});

const DETAILS = {
  name: { type: "string", description: "Up to 120 characters." },
  description: { type: "string", description: "Customers read it when the item is public. An empty text clears it." },
  internal_notes: { type: "string", description: "Only the team sees these. An empty text clears them." },
  status: { type: "string", enum: STATUSES, description: "shipped drafts an announcement and sends nothing. parked archives it." },
  color: { type: "string", description: "Like #7C5CFC, or \"none\"." },
  owner: { type: "string", description: "A teammate's email, \"me\" or \"nobody\"." },
  target: { type: "string", description: "A day (2026-03-31), a quarter (2026-Q1) or \"none\"." },
  confidence: { type: "string", enum: [...CONFIDENCE, "none"] },
  tracked_events: { type: "array", items: { type: "string" }, maxItems: 20, description: "Product events that show whether it worked once shipped. Replaces the list." },
  public: { type: "boolean", description: "Whether customers see it on the public roadmap. Changing this emails nobody." },
} as const;

type Patch = Parameters<typeof updateInitiative>[1];

/** The arguments as the page saves them. Everything is checked before the first write. */
async function readPatch(session: Session, args: Args): Promise<Patch> {
  const patch: Patch = {};
  const given = (k: string) => args[k] !== undefined && args[k] !== null;
  const long = (k: string, max: number) => { if (String(args[k]).trim().length > max) bad(`${k} takes up to ${max} characters.`); return String(args[k]).trim(); };
  if (given("name")) patch.name = long("name", 120) || bad("name can't be empty.");
  if (given("description")) patch.description = long("description", 4000) || null;
  if (given("internal_notes")) patch.internalNotes = long("internal_notes", 4000) || null;
  if (given("status")) patch.status = String(args.status);
  if (given("color")) {
    const c = String(args.color).trim();
    patch.color = /^none$/i.test(c) ? null : /^#[0-9a-f]{6}$/i.test(c) ? c : bad("color must look like #7C5CFC.");
  }
  if (given("owner")) patch.ownerWorkspaceUserId = /^nobody$/i.test(String(args.owner).trim()) ? null : (await findTeammate(session, String(args.owner))).id;
  if (given("target")) {
    const t = String(args.target).trim();
    const d = cleanPromise(t);
    if (/^none$/i.test(t)) patch.targetQuarter = null;
    else if (cleanQuarter(t.toUpperCase())) patch.targetQuarter = t.toUpperCase();
    else if (d && d !== "ship") patch.targetDate = d;
    else bad("target must be a day like 2026-03-31, a quarter like 2026-Q1, or none.");
  }
  if (given("confidence")) patch.confidence = args.confidence === "none" ? null : String(args.confidence);
  if (given("tracked_events")) patch.trackedEventNames = args.tracked_events as string[];
  return patch;
}

/** The board state in a call's arguments, on top of `base`. What the call leaves out stays as it is there. */
export function readBoard(args: Args, lists: RoadmapLists, arrHidden: boolean, base = new URLSearchParams()): RoadmapView {
  const was = readRoadmap(base);
  if (args.sort === "arr" && arrHidden) bad("Your role can't see ARR, so the roadmap can't be sorted by it.");
  return {
    as: args.layout === undefined ? was.as : args.layout as RoadmapView["as"],
    group: args.group === undefined ? was.group : args.group as GroupBy,
    sort: args.sort === undefined ? was.sort : args.sort as Sort,
    q: args.filters === undefined ? was.q : { join: args.match === "any" ? "or" : "and", of: (args.filters as unknown[]).map(c => readCond(c, roadmapFields(lists), arrHidden)) },
  };
}

export const ROADMAP_READ_TOOLS = [
  appTool({
    name: "list_roadmap_items",
    description:
      "List roadmap items with what the board and the timeline show: column, owner, target, confidence, followers, how many requests and customers ask, the revenue at stake and the product areas. In board order. Parked ones only when you ask for that status. Amounts are US dollars, and null when your role hides ARR.",
    input: {
      properties: {
        view: { type: "string", description: "A saved view's name or id, from list_saved_views." },
        column: COLUMN, status: { type: "string", enum: STATUSES }, owner: { type: "string", description: "A teammate's email, \"me\" or \"nobody\"." },
        sort: { type: "string", enum: BOARD_SORTS.map(o => o.value), description: "Default the board's order." },
        filters: { type: "array", maxItems: 20, items: { type: "object" }, description: "Conditions like {\"field\": \"Target date\", \"op\": \"late\"} or {\"field\": \"Number of customers\", \"op\": \"min\", \"value\": 5}. list_saved_views with page roadmap has the fields." },
        match: { type: "string", enum: ["all", "any"], description: "Whether every filter must hold or one is enough. Default all." },
      },
    },
    async run({ session, args, link }) {
      const show = can(session.user.perms!, "arr.view"), now = Date.now();
      const who = text(args.owner);
      const owner = !who ? undefined : /^nobody$/i.test(who) ? null : (await findTeammate(session, who)).id;
      const [{ items: rows, lists }, saved] = await Promise.all([loadBoard(session, now), args.view === undefined ? null : findView(session, "roadmap", args.view)]);
      const view = readBoard(args, lists, !show, new URLSearchParams(saved?.query));
      const fields = roadmapFields(lists), { q, skippedArr } = active(view.q, fields, !show);
      const areaName = new Map(lists.areas.map(a => [a.value, a.label]));
      const list = rows.filter(r => (args.status ? r.status === args.status : saved || r.status !== "parked")
        && (owner === undefined || r.ownerId === owner)
        // Shipped is a status, not a column, as on the board.
        && (!args.column || (r.status !== "shipped" && (r.column ?? "unscheduled") === args.column))
        && passes(r, q, fields, session.user.id, now)).sort(compare(view.sort === "arr" && !show ? "order" : view.sort));
      return {
        total: list.length,
        ...(skippedArr ? { note: "The view also filters by ARR, which your role can't see, so that part was left out." } : {}),
        items: list.map(r => ({
          short_id: r.shortId, name: r.name, status: r.status, column: r.status === "shipped" ? "shipped" : r.column ?? "unscheduled",
          public: r.isPublic, owner: r.ownerName, target: r.targetDate ?? r.targetQuarter, confidence: r.confidence, shipped_at: r.shippedAt,
          followers: r.followers, open_requests: r.requestCount, customers: r.accountCount, arr_at_stake_usd: usd(r.arrAtStakeCents, show), votes_arr_usd: usd(r.voteArrCents, show),
          areas: r.areaIds.flatMap(id => areaName.get(id) ?? []), link: link(`/initiatives/${r.id}`),
        })),
      };
    },
  }),
  appTool({
    name: "get_roadmap_item",
    description:
      "Everything on one roadmap item's page: description, the team's notes, owner, target, followers, its requests with who asked, the requests Crumb suggests for it, its changelog entry, and once it shipped, whether customers use it and feel better about it.",
    input: { properties: { item: ITEM }, required: ["item"] },
    async run({ session, args, link }) {
      const ws = session.workspace;
      const { id } = await findRoadmapItem(session, args.item);
      const [head, feedback, impact, suggested, entries] = await Promise.all([
        loadHeader(ws.id, id), loadFeedback(ws.id, id), loadImpact(ws, id),
        db.select({ shortId: items.shortId, title: items.title, reason: initiativeSuggestions.reason, confidence: initiativeSuggestions.confidence })
          .from(initiativeSuggestions).innerJoin(items, eq(items.id, initiativeSuggestions.itemId))
          .where(and(eq(items.workspaceId, ws.id), eq(initiativeSuggestions.initiativeId, id), eq(initiativeSuggestions.status, "pending"), isNull(items.initiativeId)))
          .orderBy(desc(initiativeSuggestions.confidence)).limit(50),
        db.select({ id: changelogEntries.id, title: changelogEntries.title, publishedAt: changelogEntries.publishedAt })
          .from(changelogEntries).where(and(eq(changelogEntries.workspaceId, ws.id), eq(changelogEntries.initiativeId, id))),
      ]);
      const { initiative: i, total, stats } = head ?? bad("not_found");
      return {
        short_id: i.shortId, name: i.name, status: i.status, column: i.roadmapColumn ?? "unscheduled", public: i.isPublic, link: link(`/initiatives/${i.id}`),
        description: i.description, internal_notes: i.internalNotes, color: i.color, owner: i.ownerName,
        target: day(i.targetDate) ?? i.targetQuarter, confidence: i.confidence, tracked_events: i.trackedEventNames ?? [], followers: i.followers,
        created_at: i.createdAt.toISOString(), updated_at: i.updatedAt.toISOString(),
        request_count: total, requests_by_status: stats,
        requests: feedback.slice(0, 200).map(f => ({ short_id: f.shortId, title: f.title, type: f.type, status: f.status, customer: f.accountName, from: f.submitterName, created_at: f.createdAt.toISOString() })),
        suggested_requests: suggested.map(s => ({ short_id: s.shortId, title: s.title, why: s.reason, confidence: s.confidence })),
        changelog: entries.map(e => ({ entry_id: e.id, title: e.title, published_at: e.publishedAt?.toISOString() ?? null })),
        impact: impact && {
          days_each_side: impact.days, events: impact.names, active_customers: impact.adoption && { before: impact.adoption.before, after: impact.adoption.after },
          sentiment: { before: impact.beforeS, after: impact.afterS },
        },
      };
    },
  }),
];

const siblings = (workspaceId: string, column: string | null, not: string) =>
  db.select({ id: initiatives.id, shortId: initiatives.shortId }).from(initiatives).where(and(
    eq(initiatives.workspaceId, workspaceId), column === null ? isNull(initiatives.roadmapColumn) : eq(initiatives.roadmapColumn, column),
    ne(initiatives.status, "shipped"), ne(initiatives.id, not),
  )).orderBy(asc(initiatives.roadmapOrder), asc(initiatives.shortId));

export const ROADMAP_WRITE_TOOLS = [
  appTool({
    name: "create_roadmap_item",
    writes: true,
    description: "Add a roadmap item, with its place on the board and the requests it answers. It starts private and unscheduled unless you say otherwise. Emails nobody. Look in list_roadmap_items first, so the same thing isn't on the roadmap twice.",
    input: { properties: { ...DETAILS, status: { type: "string", enum: ["open", "in_progress"] }, column: COLUMN, short_ids: FB_IDS }, required: ["name"] },
    async run({ session, args, link }) {
      editor(session);
      const { name, description, status, color, ownerWorkspaceUserId, ...rest } = await readPatch(session, args);
      const ids = args.short_ids ? (await findItems(session.workspace.id, args.short_ids as string[])).map(i => i.id) : [];
      const made = ok(await createInitiative({ name: name!, description: description ?? undefined, status, color: color ?? undefined, ownerWorkspaceUserId }));
      if (Object.keys(rest).length) ok(await updateInitiative(made.id, rest));
      // The column comes before public: nobody follows it yet, and a private move emails nobody.
      if (args.column && args.column !== "unscheduled") ok(await moveInitiative(made.id, String(args.column)));
      if (args.public === true) ok(await setInitiativePublic(made.id, true));
      if (ids.length) ok(await bulkSetInitiative(ids, made.id));
      return { ok: true, short_id: made.shortId, requests_added: ids.length, link: link(`/initiatives/${made.id}`) };
    },
  }),
  appTool({
    name: "update_roadmap_item",
    writes: true,
    description:
      "Change a roadmap item: its texts, status, owner, target, confidence, tracked events and whether customers see it. Give only what should change. Emails nobody. Setting it to shipped drafts the announcement and returns it with who it would email. To change its column use move_roadmap_item, to give it requests use place_requests.",
    input: { properties: { item: ITEM, ...DETAILS }, required: ["item"] },
    async run({ session, args, link }) {
      editor(session);
      const patch = await readPatch(session, args);
      const pub = typeof args.public === "boolean" ? args.public : undefined;
      if (!Object.keys(patch).length && pub === undefined) bad(`Nothing to change. Pass at least one of: ${Object.keys(DETAILS).join(", ")}.`);
      const it = await findRoadmapItem(session, args.item);
      // Public first: the announcement a ship drafts takes its visibility from the item.
      if (pub !== undefined && pub !== it.isPublic) ok(await setInitiativePublic(it.id, pub));
      const r = Object.keys(patch).length ? ok(await updateInitiative(it.id, patch)) : null;
      return {
        ok: true, short_id: it.shortId, link: link(`/initiatives/${it.id}`),
        ...(r?.announce ? { announcement: { entry_id: r.announce.entryId, title: r.announce.title, body: r.announce.body, published: false, ...audienceOut(r.announce.audience), next: "save_changelog_entry changes the words, publish_changelog_entry publishes it." } } : {}),
      };
    },
  }),
  appTool({
    name: "move_roadmap_item",
    writes: true,
    description:
      "Put a roadmap item in a column, or change its order there. Moving a public item to Now, Next or Later emails the people who follow it. When that would happen and email_followers isn't true, nothing moves and you get the number of followers: ask the person, then call again.",
    input: {
      properties: {
        item: ITEM, column: COLUMN,
        before: { type: "string", description: "Put it right above this item of the same column. Without it, it goes last." },
        email_followers: { type: "boolean", description: "true once the person agreed that the followers get an email." },
      },
      required: ["item", "column"],
    },
    async run({ session, args }) {
      editor(session);
      const it = await findRoadmapItem(session, args.item);
      const to = args.column === "unscheduled" ? null : String(args.column);
      if (it.status === "shipped") bad(`${it.shortId} shipped, so the board shows it under Shipped. Change its status first.`);
      const emails = it.isPublic && to !== null && to !== it.column ? it.followers : 0;
      const above = args.before ? await findRoadmapItem(session, args.before) : null;
      const rest = above ? await siblings(session.workspace.id, to, it.id) : [];
      const at = rest.findIndex(r => r.id === above?.id);
      if (above && at < 0) bad(`${above.shortId} isn't in that column. Nothing was moved.`);
      if (emails > 0 && args.email_followers !== true) {
        return { ok: false, moved: false, would_email_followers: emails, next: "Ask the person. If they agree, call again with email_followers true." };
      }
      if (above) ok(await reorderInitiatives(to, [...rest.slice(0, at), it, ...rest.slice(at)].map(r => r.id)));
      else ok(await moveInitiative(it.id, to));
      return { ok: true, moved: true, short_id: it.shortId, column: args.column, followers_emailed: emails };
    },
  }),
  appTool({
    name: "place_requests",
    writes: true,
    description:
      "Put up to 50 requests on a roadmap item, in a product area, or both, or take them off. Also answers the roadmap item Crumb suggests for them. A request has one roadmap item and one area, so this replaces the old one. A product area can send the request to a team by the workspace's rules. Emails no customer.",
    input: {
      properties: {
        short_ids: FB_IDS,
        roadmap_item: { type: "string", description: "Short id (IN-3) or name, or \"none\"." },
        product_area: { type: "string", description: "A name or a path like \"Billing / Invoices\", or \"none\"." },
        suggested_roadmap_item: { type: "string", enum: ["accept", "dismiss"] },
      },
      required: ["short_ids"],
    },
    async run({ session, args }) {
      editor(session);
      const rows = await findItems(session.workspace.id, args.short_ids as string[]);
      const item = text(args.roadmap_item), area = text(args.product_area), answer = args.suggested_roadmap_item;
      if (!item && !area && !answer) bad("Pass roadmap_item, product_area or suggested_roadmap_item.");
      if (item && answer === "accept") bad("Pass roadmap_item or suggested_roadmap_item accept, not both.");
      // Every name resolved before the first change.
      const none = (v: string) => /^none$/i.test(v);
      const ini = item && !none(item) ? (await findRoadmapItem(session, item)).id : null;
      const node = area && !none(area) ? await findArea(session.workspace.id, area) : null;
      const pending = !answer ? [] : await db.select({ id: initiativeSuggestions.id, itemId: initiativeSuggestions.itemId }).from(initiativeSuggestions)
        .where(and(inArray(initiativeSuggestions.itemId, rows.map(r => r.id)), eq(initiativeSuggestions.status, "pending"))).orderBy(desc(initiativeSuggestions.createdAt));
      const without = answer ? rows.filter(r => !pending.some(p => p.itemId === r.id)) : [];
      if (without.length) bad(`Crumb suggests no roadmap item for ${without.map(r => r.shortId).join(", ")}. Nothing was changed.`);

      if (item) ok(await bulkSetInitiative(rows.map(r => r.id), ini));
      // The page shows the newest suggestion of a request.
      for (const r of answer ? rows : []) ok(await (answer === "accept" ? acceptSuggestion : dismissSuggestion)(pending.find(p => p.itemId === r.id)!.id));
      if (area) for (const r of rows) ok(await setItemArea(r.shortId, node?.id ?? null));
      return { ok: true, changed: rows.map(r => r.shortId), ...(node ? { product_area: node.path } : {}) };
    },
  }),
  appTool({
    name: "suggest_roadmap_items",
    writes: true,
    description:
      "Let Crumb's AI suggest a roadmap item for up to 25 requests that have none. It only suggests: place_requests accepts or dismisses. Uses one of the workspace's AI actions per request. If you can read the requests and the roadmap yourself, place_requests alone is enough.",
    input: { properties: { short_ids: { ...FB_IDS, maxItems: 25, description: "Requests like FB-12, up to 25." } }, required: ["short_ids"] },
    async run({ session, args }) {
      editor(session);
      const rows = await findItems(session.workspace.id, args.short_ids as string[]);
      const r = ok(await clusterItems(rows.map(i => i.id)));
      const made = await db.select({ shortId: items.shortId, name: initiatives.name, ini: initiatives.shortId, reason: initiativeSuggestions.reason })
        .from(initiativeSuggestions).innerJoin(items, eq(items.id, initiativeSuggestions.itemId)).innerJoin(initiatives, eq(initiatives.id, initiativeSuggestions.initiativeId))
        .where(and(inArray(items.id, rows.map(i => i.id)), eq(initiativeSuggestions.status, "pending")));
      return { new_suggestions: r.suggested, skipped: r.skipped, waiting: made.map(m => ({ short_id: m.shortId, roadmap_item: m.ini, name: m.name, why: m.reason })) };
    },
  }),
];
