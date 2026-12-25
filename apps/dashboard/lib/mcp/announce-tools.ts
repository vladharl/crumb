import "server-only";
import { and, eq } from "drizzle-orm";
import { changelogEntries, db, items, notices } from "@crumb/db";
import {
  createChangelogEntry, deleteChangelogEntry, draftChangelogBody, draftFromShipped, publishEntry, updateChangelogEntry,
} from "@/app/(app)/changelog/actions";
import { checkNotice, saveNoticeSettings, sendNotice, stopNotice } from "@/app/(app)/notices/actions";
import type { Session } from "@/lib/auth";
import { draftAudience, listChangelogEntries } from "@/lib/changelog";
import { cleanLinks, MAX_LINKS } from "@/lib/changelog-release";
import { LANG_NAMES, type CustomerLang } from "@/lib/email/customer-i18n";
import { CHANNEL_NAMES, MAX_PER_MINUTE, NOTICE_STATUSES, SKIP_TEXT, channelsReady, perMinute, type NoticeChannel, type SkipReason } from "@/lib/notices/core";
import { listNotices } from "@/lib/notices/db";
import { may } from "@/lib/permissions";
import { appTool, bad, CODE, codeOf, findItems, needCode, ok, text, type Args } from "./app-session";
import { audienceOut } from "./roadmap-tools";

// Telling many people at once: the changelog and the messages to everyone who
// asked. What emails a crowd, or deletes, takes two calls: the first counts and
// gives a code, the second passes it (codeOf in app-session.ts).

const UUID = /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const ENTRY = { type: "string", description: "The entry's id from list_changelog." };
const editor = ({ user }: Session) => { if (!may(user, "roadmap.edit")) bad("Your role can't change the changelog."); };

async function findEntry({ workspace }: Session, id: unknown) {
  const q = String(id).trim();
  const [e] = UUID.test(q) ? await db.select().from(changelogEntries).where(and(eq(changelogEntries.workspaceId, workspace.id), eq(changelogEntries.id, q))).limit(1) : [];
  return e ?? bad(`No changelog entry "${q}". list_changelog has their ids.`);
}
const entryPage = (id: string) => `/changelog?entry=${id}`;

const MESSAGE = {
  short_id: { type: "string", description: "The request, like FB-12." },
  status: { type: "string", enum: NOTICE_STATUSES, description: "What to tell them the request is now." },
  audience: { type: "string", enum: ["requesters", "accounts"], description: "requesters (default): everyone who asked. accounts: also their colleagues." },
  channel: { type: "string", enum: ["email", "braze", "sfmc"], description: "Default email. braze and sfmc (Marketing Cloud) need an admin to set them up first." },
  message: { type: "string", description: "Up to 2,000 characters, shown under the status. It isn't translated." },
};

/** Who a mass message would reach. The code counts the ones sent before, so a repeated send doesn't go out twice. */
async function messagePlan(session: Session, args: Args, link: (path: string) => string) {
  if (!may(session.user, "requests.edit")) bad("Your role can't message customers.");
  const [it] = await findItems(session.workspace.id, [String(args.short_id)]);
  const [row] = await db.select({ into: items.mergedIntoId }).from(items).where(eq(items.id, it!.id));
  if (row!.into) bad(`${it!.shortId} was merged into another request. Use that one: its message also reaches the people of the merged ones.`);
  const audience = String(args.audience ?? "requesters"), channel = String(args.channel ?? "email") as NoticeChannel;
  if (!channelsReady(session.workspace.notices).includes(channel)) bad(`${CHANNEL_NAMES[channel]} isn't set up. An admin does that at ${link("/notices/settings")}.`);
  const message = text(args.message) ?? "";
  if (message.length > 2000) bad("message takes up to 2,000 characters.");
  const { preview: p } = ok(await checkNotice({ itemId: it!.id, audience, channel }));
  const before = await db.$count(notices, and(eq(notices.workspaceId, session.workspace.id), eq(notices.itemId, it!.id)));
  return { it: it!, audience, channel, message, preview: p, code: codeOf("send_mass_message", it!.id, args.status, audience, channel, message, p.willSend, before) };
}

export const ANNOUNCE_READ_TOOLS = [
  appTool({
    name: "list_changelog",
    description: "List changelog entries, drafts first, with their text, version and links. Each draft says how many people publishing it would email and how many open requests it could mark shipped.",
    input: { properties: { state: { type: "string", enum: ["draft", "published"] }, limit: { type: "integer", description: "Max entries (default 25, max 100)." } } },
    async run({ session, args, link }) {
      const all = (await listChangelogEntries(session.workspace.id)).filter(e => !args.state || (args.state === "draft") === !e.publishedAt);
      const shown = all.slice(0, Math.min(Math.max(1, Number(args.limit ?? 25)), 100));
      const count = may(session.user, "roadmap.edit");
      return {
        total: all.length,
        entries: await Promise.all(shown.map(async e => ({
          entry_id: e.id, title: e.title, body: e.body, public: e.isPublic, version: e.version, links: e.links,
          published_at: e.publishedAt?.toISOString() ?? null, created_at: e.createdAt.toISOString(),
          ...(count && !e.publishedAt ? { publishing: audienceOut(await draftAudience(session.workspace.id, e)) } : {}),
          link: link(entryPage(e.id)),
        }))),
      };
    },
  }),
  appTool({
    name: "prepare_changelog_delete",
    description: "See the changelog entry that would be deleted. This deletes nothing. It gives the code that delete_changelog_entry needs. A deleted entry can't be brought back. To only hide a published one from customers, use save_changelog_entry with public false.",
    input: { properties: { entry_id: ENTRY }, required: ["entry_id"] },
    async run({ session, args, link }) {
      editor(session);
      const e = await findEntry(session, args.entry_id);
      return { nothing_deleted_yet: true, title: e.title, published_at: e.publishedAt?.toISOString() ?? null, code: deleteCode(e), next: "delete_changelog_entry with this code", open_to_confirm: link(entryPage(e.id)) };
    },
  }),
  appTool({
    name: "list_mass_messages",
    description: "List the messages sent to everyone who asked for something, newest first: how many people got each one, how many were skipped or failed, and whether it is still going out. Also the ways to send and the sending speed.",
    input: { properties: { limit: { type: "integer", description: "Max messages (default 25, max 50)." } } },
    async run({ session: { workspace, user }, args, link }) {
      const rows = await listNotices(workspace.id, Math.min(Math.max(1, Number(args.limit ?? 25)), 50));
      return {
        messages: rows.map(n => ({
          message_id: n.id, short_id: n.shortId, title: n.title, says: n.toStatus, message: n.message, audience: n.audience, channel: n.channel,
          state: n.state, people: n.total, sent: n.sent, skipped: n.skipped, failed: n.failed, last_error: n.failed ? n.lastError : null, by: n.by,
          created_at: n.createdAt.toISOString(), finished_at: n.finishedAt?.toISOString() ?? null,
        })),
        channels_ready: channelsReady(workspace.notices), per_minute: perMinute(workspace.notices), link: link("/notices"),
        ...(may(user, "settings.manage") ? { set_up_braze_or_marketing_cloud: link("/notices/settings") } : {}),
      };
    },
  }),
  appTool({
    name: "prepare_mass_message",
    description:
      "Prepare one message to everyone who asked for a request, or to everyone at their companies, and count who would get it. This sends nothing. It gives the code that send_mass_message needs, and a page with the message filled in, where the person can send it instead. The status it names isn't changed. To write to the people behind a few requests, use tell_customers.",
    input: { properties: MESSAGE, required: ["short_id", "status"] },
    async run({ session, args, link }) {
      const { it, audience, channel, message, preview: p, code } = await messagePlan(session, args, link);
      const q = new URLSearchParams({ item: it!.shortId, status: String(args.status), audience, channel, ...(message ? { message } : {}) });
      return {
        nothing_sent_yet: true, short_id: it!.shortId, title: it!.title, would_get_it: p.willSend, who_asked: p.asked,
        skipped: Object.entries(p.skipped).map(([why, people]) => ({ why: SKIP_TEXT[why as SkipReason], people })),
        languages: Object.fromEntries(Object.entries(p.langs).map(([l, n]) => [LANG_NAMES[l as CustomerLang] ?? l, n])),
        ...(p.willSend ? { code, next: "send_mass_message with the same arguments and this code", open_to_check_and_send: link(`/notices?${q}`) } : { note: "Nobody would get this message." }),
      };
    },
  }),
];

const deleteCode = (e: Awaited<ReturnType<typeof findEntry>>) => codeOf("delete_changelog_entry", e.id, e.title, e.body, e.publishedAt);

export const ANNOUNCE_WRITE_TOOLS = [
  appTool({
    name: "send_mass_message",
    writes: true,
    description: "Send one message to everyone who asked for a request. Call prepare_mass_message first, show the person the text and how many people get it, and pass the same arguments and its code after their yes. It can be stopped with update_mass_messages while it goes out, but what is sent stays sent.",
    input: { properties: { ...MESSAGE, code: CODE }, required: ["short_id", "status", "code"] },
    async run({ session, args, link }) {
      const { it, audience, channel, message, code } = await messagePlan(session, args, link);
      needCode(args.code, code, "prepare_mass_message");
      const r = ok(await sendNotice({ itemId: it.id, toStatus: String(args.status), audience, channel, message }));
      return { ok: true, message_id: r.id, going_out_to: r.queued, link: link("/notices") };
    },
  }),
  appTool({
    name: "delete_changelog_entry",
    writes: true,
    description: "Delete a changelog entry for good. Call prepare_changelog_delete first, and pass its code after the person's yes.",
    input: { properties: { entry_id: ENTRY, code: CODE }, required: ["entry_id", "code"] },
    async run({ session, args }) {
      editor(session);
      const e = await findEntry(session, args.entry_id);
      needCode(args.code, deleteCode(e), "prepare_changelog_delete");
      ok(await deleteChangelogEntry(e.id));
      return { ok: true, deleted: e.title };
    },
  }),
  appTool({
    name: "save_changelog_entry",
    writes: true,
    description: "Write a new changelog entry as a draft, or change one by its entry_id (give only what should change). Customers see a change to a published public entry right away. Emails nobody.",
    input: {
      properties: {
        entry_id: { ...ENTRY, description: `${ENTRY.description} Leave it out for a new draft.` },
        title: { type: "string", description: "Up to 200 characters." },
        body: { type: "string", description: "Up to 8,000 characters." },
        public: { type: "boolean", description: "false keeps it inside the team. A new one is public once published." },
        version: { type: "string", description: "Like 2.4.0. An empty text clears it." },
        links: { type: "array", maxItems: MAX_LINKS, items: { type: "object", properties: { url: { type: "string" }, label: { type: "string" } }, required: ["url"] }, description: "Replaces the links." },
      },
    },
    async run({ session, args, link }) {
      editor(session);
      if (typeof args.title === "string" && args.title.trim().length > 200) bad("title takes up to 200 characters.");
      if (typeof args.body === "string" && args.body.trim().length > 8000) bad("body takes up to 8,000 characters.");
      const raw = args.links as Array<{ url: string; label?: string }> | undefined;
      const links = raw ? cleanLinks(raw) : undefined;
      if (raw && links!.length !== raw.length) bad("Each link needs a web address (https://…) of up to 500 characters.");
      const given = {
        ...(typeof args.title === "string" ? { title: args.title } : {}), ...(typeof args.body === "string" ? { body: args.body } : {}),
        ...(typeof args.public === "boolean" ? { isPublic: args.public } : {}), ...(typeof args.version === "string" ? { version: args.version } : {}), ...(links ? { links } : {}),
      };
      if (!args.entry_id) {
        const { id } = ok(await createChangelogEntry({ ...given, title: text(args.title) ?? bad("A new entry needs a title.") }));
        return { ok: true, entry_id: id, published: false, link: link(entryPage(id)) };
      }
      const e = await findEntry(session, args.entry_id);
      if (!Object.keys(given).length) bad("Nothing to change. Pass title, body, public, version or links.");
      ok(await updateChangelogEntry(e.id, given));
      return { ok: true, entry_id: e.id, published: !!e.publishedAt, link: link(entryPage(e.id)) };
    },
  }),
  appTool({
    name: "draft_changelog",
    writes: true,
    description:
      "With entry_id, Crumb's AI writes a text for that draft and returns it without saving it (save_changelog_entry does), for one AI action. Without entry_id, it saves a new draft from every request that shipped since the last published entry: AI writes it where the plan has AI, otherwise it is a list of the titles.",
    input: { properties: { entry_id: ENTRY } },
    async run({ session, args, link }) {
      editor(session);
      if (args.entry_id) {
        const e = await findEntry(session, args.entry_id);
        return { saved: false, entry_id: e.id, body: ok(await draftChangelogBody(e.id)).body };
      }
      const r = ok(await draftFromShipped());
      const e = await findEntry(session, r.id);
      return { saved: true, published: false, entry_id: r.id, from_requests: r.count, title: e.title, body: e.body, link: link(entryPage(r.id)) };
    },
  }),
  appTool({
    name: "publish_changelog_entry",
    writes: true,
    description:
      "Publish a changelog draft. When that emails nobody, it is published right away. When it would email customers or followers, or has open requests to mark shipped, the first call publishes nothing: it gives the numbers and a code. Show them to the person, and call again with the code after their yes. An entry publishes once.",
    input: { properties: { entry_id: ENTRY, mark_shipped: { type: "boolean", description: "With the code: also move the roadmap item's open requests to Shipped." }, code: CODE }, required: ["entry_id"] },
    async run({ session, args, link }) {
      editor(session);
      const e = await findEntry(session, args.entry_id);
      if (e.publishedAt) bad(`"${e.title}" is published already.`);
      const a = await draftAudience(session.workspace.id, e);
      const who = audienceOut(a);
      const code = codeOf("publish_changelog_entry", e.id, e.title, e.body, e.isPublic, who);
      if (text(args.code)) needCode(args.code, code, "publish_changelog_entry without a code");
      else if (args.mark_shipped === true || who.emails_people + who.emails_public_followers > 0 || who.open_requests > 0) {
        return { ok: false, published: false, title: e.title, body: e.body, ...who, code, next: "publish_changelog_entry with this code, and mark_shipped if the open requests are done", open_to_publish: link(entryPage(e.id)) };
      }
      const r = ok(await publishEntry(e.id, { markShipped: args.mark_shipped === true }));
      return { ok: true, published: true, title: e.title, public: e.isPublic, emailed: (r.announced ? r.delivered : 0) + r.followers, ...(r.announced ? { failed: r.failed, marked_shipped: r.marked } : {}) };
    },
  }),
  appTool({
    name: "update_mass_messages",
    writes: true,
    description: "Stop a message that is still going out, so the people left don't get it, or, as an admin, set how many go out a minute or disconnect Braze or Marketing Cloud. A stopped message can't be started again. To send one, start with prepare_mass_message.",
    input: {
      properties: {
        stop: { type: "string", description: "A message_id from list_mass_messages." },
        per_minute: { type: "integer", description: `1 to ${MAX_PER_MINUTE}.` },
        disconnect: { type: "string", enum: ["braze", "sfmc"] },
      },
    },
    async run({ session: { workspace, user }, args }) {
      const stop = text(args.stop), rate = args.per_minute as number | undefined;
      if (!stop && !rate && !args.disconnect) bad("Pass stop, per_minute or disconnect.");
      if ((rate || args.disconnect) && !may(user, "settings.manage")) bad("Only workspace admins can change how messages are sent.");
      if (rate && (rate < 1 || rate > MAX_PER_MINUTE)) bad(`per_minute goes from 1 to ${MAX_PER_MINUTE}.`);
      if (stop) {
        const r = UUID.test(stop) ? await stopNotice(stop) : { ok: false as const, error: "not_found" };
        if (!r.ok) bad(r.error === "not_found" ? "No message with that id is still going out." : r.error);
      }
      if (rate || args.disconnect) {
        ok(await saveNoticeSettings({
          perMinute: rate ?? perMinute(workspace.notices), braze: args.disconnect === "braze" ? "remove" : null, sfmc: args.disconnect === "sfmc" ? "remove" : null,
        }));
      }
      return { ok: true, ...(stop ? { stopped: stop } : {}), ...(rate ? { per_minute: rate } : {}), ...(args.disconnect ? { disconnected: args.disconnect } : {}) };
    },
  }),
];
