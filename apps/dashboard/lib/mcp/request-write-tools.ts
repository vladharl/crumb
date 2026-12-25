import "server-only";
import { and, eq } from "drizzle-orm";
import { db, inboundCaptures, queues } from "@crumb/db";
import { VENDOR_STATUSES } from "@crumb/ui";
import { createItemFromCapture, dismissCapture, restoreCapture } from "@/app/(app)/captures/actions";
import { setCustomValue } from "@/app/(app)/field-values-actions";
import { acceptTriageAssignee, bulkAssign, bulkUpdateStatus, dismissTriage } from "@/app/(app)/inbox/actions";
import { addEvidence, dismissEvidence, unsortEvidence } from "@/app/(app)/inbox/evidence-actions";
import {
  changePromise, createReply, dismissDuplicateSuggestion, draftReplyAction, mergeItems, replyAndSetStatus, setQueue, translateItem, unmergeItem, updateType,
} from "@/app/(app)/thread/[shortId]/actions";
import { moderate } from "@/app/(app)/thread/[shortId]/portal-actions";
import { tell } from "@/app/(app)/thread/[shortId]/tell-actions";
import { decideProposal } from "@/lib/agent/decide";
import { askAny } from "@/lib/ai/ask-any";
import { coerceValue } from "@/lib/custom-fields";
import { listFields } from "@/lib/custom-fields-db";
import { tellList } from "@/lib/items/mutations";
import { loadThread } from "@/app/(app)/thread/[shortId]/load";
import { contentTypeAllowed, storeFile } from "@/lib/attachments/store";
import type { Session } from "@/lib/auth";
import { may } from "@/lib/permissions";
import { cleanPromise } from "@/lib/promise";
import { deletePlan } from "./request-read-tools";
import { deleteItems } from "@/app/(app)/items/delete-actions";
import { appTool, bad, CODE, findItems, findTeammate, needCode, ok, text } from "./app-session";

// Changing requests the way the Inbox and a request's page do. Tools that can
// email a customer are apart from the ones that can't, so an assistant's
// permission prompt says which it is.

const TYPES = ["bug", "idea", "question"] as const;
const SHORT_ID = { type: "string", description: "The request's short id, e.g. FB-42." };
const FILES_MAX = 7 * 1024 * 1024;
const FILES = {
  type: "array", maxItems: 5, description: "Up to 5 files, 7 MB together.",
  items: { type: "object", required: ["name", "content_type", "base64"], properties: { name: { type: "string" }, content_type: { type: "string", description: "Like image/png, application/pdf or text/csv." }, base64: { type: "string", description: "The file itself, as base64." } } },
};
/** Stores files the way the reply box does, for the reply that comes next. All are read before one is kept. */
async function keepFiles({ workspace, user }: Session, given: unknown): Promise<string[]> {
  const files = ((given ?? []) as Record<string, string>[]).map(f => {
    const b64 = f.base64!.replace(/^data:[^,]*,/, "").replace(/\s/g, "");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) bad(`${f.name} isn't base64.`);
    if (!contentTypeAllowed(f.content_type!)) bad(`Crumb doesn't take files of type ${f.content_type}.`);
    return { filename: f.name!, contentType: f.content_type!, bytes: Buffer.from(b64, "base64") };
  });
  if (files.reduce((n, f) => n + f.bytes.length, 0) > FILES_MAX) bad("The files are over 7 MB together.");
  const ids: string[] = [];
  for (const f of files) ids.push((await storeFile(workspace, f, { uploadedByWorkspaceUserId: user.id })).row.id);
  return ids;
}
const SHORT_IDS = { type: "array", items: { type: "string" }, maxItems: 50, description: "Up to 50 short ids, e.g. [\"FB-42\"]." };
const UUID = /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const uuid = (v: unknown, name: string): string => (typeof v === "string" && UUID.test(v) ? v : bad(`${name} isn't an id Crumb gave you.`));
const editor = (user: Parameters<typeof may>[0]) => { if (!may(user, "requests.edit")) bad("forbidden"); };

export const REQUEST_WRITE_TOOLS = [
  appTool({
    name: "delete_requests",
    writes: true,
    settings: true,
    description: "Delete requests for good, with their replies and files, or mark them as spam, which deletes them and blocks who sent them. Emails nobody. Call prepare_delete first, show the person the list, and pass the same arguments and its code after their yes. Admins only.",
    input: {
      properties: { short_ids: { type: "array", items: { type: "string" }, maxItems: 50 }, spam: { type: "boolean" }, with_merged: { type: "boolean" }, code: CODE },
      required: ["short_ids", "code"],
    },
    async run({ session, args }) {
      const p = await deletePlan(session, args);
      needCode(args.code, p.code, "prepare_delete");
      const r = ok(await deleteItems(p.requests.map(x => x.short_id), p.spam ? "spam" : "delete", p.withMerged));
      return { ok: true, deleted: r.deleted, merged_requests_back: r.restored, people_blocked: r.blocked };
    },
  }),
  appTool({
    name: "update_items",
    writes: true,
    description:
      "Change up to 50 requests at once: type, owner, team, custom fields, the reminder to write to the customer again, and Crumb's suggestions about them. Never emails a customer. Give only what should change. Everything is checked first, so a wrong name changes nothing.",
    input: {
      properties: {
        short_ids: SHORT_IDS,
        type: { type: "string", enum: TYPES },
        assignee: { type: "string", description: "A teammate's email, \"me\", or \"nobody\" to unassign." },
        team: { type: "string", description: "A team's name, or \"none\"." },
        fields: { type: "object", description: "Custom fields by name, e.g. {\"Region\": \"EU\"}. null clears one." },
        remind_on: { type: "string", description: "When to write to the customer again: a day (YYYY-MM-DD), \"ship\" for when it ships, or \"never\"." },
        suggested_owner: { type: "string", enum: ["accept", "dismiss"], description: "Answer the owner Crumb suggests." },
        not_a_duplicate: { type: "boolean", description: "true dismisses the suggested duplicate." },
      },
      required: ["short_ids"],
    },
    async run({ session, args }) {
      const { workspace, user } = session;
      editor(user);
      const rows = await findItems(workspace.id, args.short_ids as string[]);
      const given = Object.keys(args).filter(k => k !== "short_ids" && args[k] !== undefined && args[k] !== null && args[k] !== false);
      if (!given.length) bad("Nothing to change. Pass at least one of: type, assignee, team, fields, remind_on, suggested_owner, not_a_duplicate.");
      if (args.assignee && args.suggested_owner === "accept") bad("Pass assignee or suggested_owner accept, not both.");

      // Every name resolved before the first change.
      const who = text(args.assignee);
      const owner = !who ? undefined : /^nobody$/i.test(who) ? null : (await findTeammate(session, who)).id;
      const teamName = text(args.team);
      let team: string | null | undefined;
      if (teamName) {
        const teams = await db.select({ id: queues.id, name: queues.name }).from(queues).where(eq(queues.workspaceId, workspace.id));
        const hit = teams.find(t => t.name.toLowerCase() === teamName.toLowerCase());
        team = hit?.id ?? (/^none$/i.test(teamName) ? null : bad(`No team "${teamName}". Teams: ${teams.map(t => t.name).join(", ") || "none yet"}.`));
      }
      const remind = text(args.remind_on);
      const promise = !remind ? undefined : /^never$/i.test(remind) ? null : cleanPromise(remind.toLowerCase()) ?? bad("remind_on must be a day like 2026-01-31, \"ship\" or \"never\".");
      const values: Array<[id: string, value: unknown]> = [];
      if (args.fields) {
        const defs = await listFields(workspace.id, "item");
        for (const [name, v] of Object.entries(args.fields as object)) {
          const def = defs.find(f => f.label.toLowerCase() === name.trim().toLowerCase()) ?? bad(`No field "${name}". Fields: ${defs.map(f => f.label).join(", ") || "none yet"}.`);
          try { coerceValue(def, v); } catch { bad(`${def.label} can't hold that value.${def.options.length ? ` Choices: ${def.options.join(", ")}.` : ` It is a ${def.type}.`}`); }
          values.push([def.id, v]);
        }
      }

      for (const { id, shortId } of rows) {
        if (args.type) ok(await updateType(shortId, String(args.type)));
        if (team !== undefined) ok(await setQueue(shortId, team));
        for (const [field, v] of values) ok(await setCustomValue("item", shortId, field, v));
        if (promise !== undefined) ok(await changePromise(shortId, promise));
        if (args.not_a_duplicate === true) ok(await dismissDuplicateSuggestion(shortId));
        if (args.suggested_owner === "dismiss") ok(await dismissTriage(id));
      }
      const noSuggestion: string[] = [];
      if (args.suggested_owner === "accept") for (const { id, shortId } of rows) {
        const r = await acceptTriageAssignee(id);
        if (!r.ok && r.error === "no_suggestion") noSuggestion.push(shortId); else ok(r);
      }
      // One alert to the new owner for the lot.
      if (owner !== undefined) ok(await bulkAssign(rows.map(r => r.id), owner));
      return { ok: true, changed: rows.map(r => r.shortId), what: given, ...(noSuggestion.length ? { no_suggested_owner: noSuggestion } : {}) };
    },
  }),
  appTool({
    name: "update_statuses",
    writes: true,
    description:
      "Set one status on up to 50 requests. Works like update_item_status for each: planned, progress, shipped, declined and deferred email the customers who can be emailed, and a reason is required for declined, deferred and duplicate, and for planned when the workspace keeps a decision log. decided_by names who made the call when it wasn't you. Requests merged into another one are skipped. Tell the person how many customers may get an email before you call this.",
    input: {
      properties: {
        short_ids: SHORT_IDS,
        status: { type: "string", enum: VENDOR_STATUSES },
        reason: { type: "string", description: "The customers who are emailed can read it." },
        decided_by: { type: "string", description: "A teammate's email." },
      },
      required: ["short_ids", "status"],
    },
    async run({ session, args }) {
      const rows = await findItems(session.workspace.id, args.short_ids as string[]);
      const owner = text(args.decided_by) ? (await findTeammate(session, text(args.decided_by)!)).id : undefined;
      const r = ok(await bulkUpdateStatus(rows.map(x => x.id), String(args.status), text(args.reason) ?? undefined, owner));
      return { ok: r.failed === 0, changed: r.affected, failed: r.failed, first_error: r.firstError ?? null, skipped_merged: r.skipped ?? 0, customers_emailed: r.emailed ?? 0 };
    },
  }),
  appTool({
    name: "reply_with_files",
    writes: true,
    description: "Reply to a request with files attached. The customer gets it by email when they can be emailed. internal: true makes it a note only the team sees. Show the person the text before you send it. Without files, use reply_to_item.",
    input: { properties: { short_id: SHORT_ID, body: { type: "string", description: "May be left out when the files say it all." }, files: FILES, internal: { type: "boolean" } }, required: ["short_id", "files"] },
    async run({ session, args }) {
      if (args.internal !== true) editor(session.user);
      if (!(args.files as unknown[]).length) bad("files is empty. reply_to_item sends a reply without files.");
      const [it] = await findItems(session.workspace.id, [String(args.short_id)]), ids = await keepFiles(session, args.files);
      const r = ok(await createReply({ itemShortId: it!.shortId, body: text(args.body) ?? "", internal: args.internal === true, attachmentIds: ids }));
      return { ok: true, short_id: it!.shortId, reply_id: r.replyId, files: ids.length, internal: args.internal === true, emailed: r.emailed };
    },
  }),
  appTool({
    name: "reply_and_close",
    writes: true,
    description: "Answer the customer and close the request as shipped or declined in one step, so they get one email with the outcome and your words. For declined, the reply is the reason. Show the person the text before you send it.",
    input: {
      properties: { short_id: SHORT_ID, body: { type: "string", description: "The reply the customer reads." }, outcome: { type: "string", enum: ["shipped", "declined"] }, files: FILES },
      required: ["short_id", "body", "outcome"],
    },
    async run({ session, args }) {
      editor(session.user);
      const [it] = await findItems(session.workspace.id, [String(args.short_id)]);
      const r = ok(await replyAndSetStatus({ itemShortId: it!.shortId, body: String(args.body), status: args.outcome as "shipped" | "declined", attachmentIds: await keepFiles(session, args.files) }));
      return { ok: true, short_id: it!.shortId, status: args.outcome, emailed: r.emailed, merged_emailed: r.mergedEmailed };
    },
  }),
  appTool({
    name: "merge_items",
    writes: true,
    description: "Merge a request into another one that asks for the same thing. It becomes a duplicate, its customer counts toward the other request and hears its outcome, and may get one email about it now (find_duplicates says who). unmerge_item undoes the merge, not the email.",
    input: { properties: { short_id: { ...SHORT_ID, description: "The request to fold in, e.g. FB-42." }, into: { type: "string", description: "The request that stays, e.g. FB-7." } }, required: ["short_id", "into"] },
    async run({ session: { workspace }, args }) {
      const a = (await findItems(workspace.id, [String(args.short_id)]))[0]!;
      const b = (await findItems(workspace.id, [String(args.into)]))[0]!;
      const r = ok(await mergeItems(a.shortId, b.shortId));
      return { ok: true, merged: a.shortId, into: b.shortId, emailed: r.emailed };
    },
  }),
  appTool({
    name: "unmerge_item",
    writes: true,
    description: "Undo a merge: the request stands alone again with the status it had before, and takes back the requests that came along with it. Emails nobody.",
    input: { properties: { short_id: SHORT_ID }, required: ["short_id"] },
    async run({ session: { workspace }, args }) {
      const [it] = await findItems(workspace.id, [String(args.short_id)]);
      const r = ok(await unmergeItem(it!.shortId));
      return { ok: true, short_id: it!.shortId, status: r.status, came_back_with_it: r.carried };
    },
  }),
  appTool({
    name: "draft_reply",
    writes: true,
    description: "Have Crumb draft a reply to a request in the team's own tone, from its conversation. Sends nothing: show the draft to the person, then use reply_to_item or reply_and_close. Uses one of the workspace's AI actions.",
    input: { properties: { short_id: SHORT_ID }, required: ["short_id"] },
    async run({ session: { workspace }, args }) {
      const [it] = await findItems(workspace.id, [String(args.short_id)]);
      return { short_id: it!.shortId, draft: ok(await draftReplyAction(it!.shortId)).draft, sent: false };
    },
  }),
  appTool({
    name: "translate_item",
    writes: true,
    description: "Translate a request into English and keep the translation on it for the whole team. The original stays. Uses one of the workspace's AI actions.",
    input: { properties: { short_id: SHORT_ID }, required: ["short_id"] },
    async run({ session: { workspace, user }, args }) {
      const [it] = await findItems(workspace.id, [String(args.short_id)]);
      ok(await translateItem(it!.shortId));
      const d = await loadThread(workspace, it!.shortId, may(user, "requests.edit"));
      return { short_id: it!.shortId, title: d?.item.titleTranslated, body: d?.item.bodyTranslated };
    },
  }),
  appTool({
    name: "tell_customers",
    writes: true,
    description: "Tell the people who asked for a shipped or declined request what came of it. Crumb emails the ones in email and records the ones in told_by_hand as told, for people someone answered in another tool. Each person is told once. Call list_untold with the short_id for the person_ids, and show the person who will be emailed first.",
    input: {
      properties: {
        short_id: SHORT_ID,
        email: { type: "array", items: { type: "string" }, maxItems: 200, description: "person_ids to email, or [\"all\"] for everyone who can be emailed and wasn't told." },
        told_by_hand: { type: "array", items: { type: "string" }, maxItems: 200, description: "person_ids that someone already told in another tool." },
      },
      required: ["short_id"],
    },
    async run({ session: { workspace, user }, args }) {
      editor(user);
      const [it] = await findItems(workspace.id, [String(args.short_id)]);
      const people = ((await tellList(workspace.id, it!.shortId)) ?? bad("not_found")).people;
      const ids = (v: unknown) => ((v ?? []) as string[]).map(s => people.find(p => p.submitterId === s)?.submitterId ?? bad(`${s} didn't ask for ${it!.shortId}. Nobody was told.`));
      const all = (args.email as string[] | undefined)?.some(s => s.toLowerCase() === "all");
      const email = all ? people.filter(p => !p.told && p.how === "email").map(p => p.submitterId) : ids(args.email);
      const byHand = ids(args.told_by_hand);
      if (!email.length && !byHand.length) return { ok: true, emailed: 0, recorded: 0, note: "Nobody left to tell this way." };
      const r = ok(await tell({ shortId: it!.shortId, email, byHand }));
      return { ok: r.failed === 0, short_id: it!.shortId, emailed: r.emailed, recorded: r.marked, failed: r.failed };
    },
  }),
  appTool({
    name: "review_capture",
    writes: true,
    description: "Sort one message from list_review_queue: create makes it a request, dismiss sets it aside, restore brings a dismissed one back. For create, leave out what the message already says: the account defaults to the suggested one. Emails nobody.",
    input: {
      properties: {
        capture_id: { type: "string" },
        action: { type: "string", enum: ["create", "dismiss", "restore"] },
        type: { type: "string", enum: TYPES, description: "Required for create." },
        account: { type: "string", description: "The customer account's name. Default: the suggested one." },
        title: { type: "string", description: "Default: the subject." },
        body: { type: "string", description: "Default: the message." },
        submitter_name: { type: "string" }, submitter_email: { type: "string" },
      },
      required: ["capture_id", "action"],
    },
    async run({ session: { workspace, user }, args, link }) {
      editor(user);
      const [cap] = await db.select().from(inboundCaptures)
        .where(and(eq(inboundCaptures.workspaceId, workspace.id), eq(inboundCaptures.id, uuid(args.capture_id, "capture_id")))).limit(1);
      if (!cap) return bad("No such message in this workspace. list_review_queue lists them.");
      if (args.action === "restore") { ok(await restoreCapture(cap.id)); return { ok: true, status: "pending" }; }
      if (cap.status !== "pending") bad("This message was already sorted.");
      if (args.action === "dismiss") { ok(await dismissCapture(cap.id)); return { ok: true, status: "dismissed" }; }
      const known = cap.fromEmail && !/\.invalid$/i.test(cap.fromEmail) ? cap.fromEmail : undefined;
      const r = ok(await createItemFromCapture({
        captureId: cap.id,
        accountName: text(args.account) ?? cap.suggestedAccountName ?? bad("account is required: Crumb has no suggestion for this one."),
        submitterEmail: text(args.submitter_email) ?? known,
        submitterName: text(args.submitter_name) ?? cap.fromName ?? undefined,
        type: text(args.type) ?? bad("type is required to create a request"),
        title: text(args.title) ?? text(cap.subject) ?? bad("title is required: this message has no subject"),
        body: text(args.body) ?? cap.body,
      }));
      return { ok: true, short_id: r.shortId, link: link(`/thread/${r.shortId}`) };
    },
  }),
  appTool({
    name: "sort_reviews",
    writes: true,
    description: "Sort app reviews and public posts from list_review_queue: add ties them to a request as evidence, dismiss sets them aside, undo puts them back in the queue. Pick them by ids, or a whole group for add and dismiss. Emails nobody.",
    input: {
      properties: {
        action: { type: "string", enum: ["add", "dismiss", "undo"] },
        ids: { type: "array", items: { type: "string" }, maxItems: 500 },
        group: { type: "string", description: "A group from list_review_queue, to take all of it." },
        short_id: { ...SHORT_ID, description: "The request to add them to. Required for add." },
      },
      required: ["action"],
    },
    async run({ session: { workspace }, args }) {
      const ids = ((args.ids ?? []) as string[]).map(v => uuid(v, "Every entry of ids"));
      const group = typeof args.group === "string" ? args.group : undefined;
      if (!ids.length && group === undefined) bad("Pass ids or a group.");
      if (ids.length && group !== undefined) bad("Pass ids or a group, not both.");
      if (args.action === "undo") return { ok: true, count: ok(await unsortEvidence(ids.length ? ids : bad("undo takes ids"))).count };
      const pick = ids.length ? { ids } : { group };
      if (args.action === "dismiss") {
        const r = ok(await dismissEvidence(pick));
        return { ok: true, count: r.count, ids: r.ids };
      }
      const [it] = await findItems(workspace.id, [text(args.short_id) ?? bad("short_id is required to add reviews to a request")]);
      return { ok: true, count: ok(await addEvidence(pick, it!.shortId)).count, short_id: it!.shortId };
    },
  }),
  appTool({
    name: "moderate_post",
    writes: true,
    description: "Decide on an idea that a customer posted on the public ideas page: approve shows it to everyone, reject keeps it private, hide takes a public one down, lock and unlock control new comments, ban rejects it and blocks the author everywhere in Crumb.",
    input: {
      properties: { short_id: SHORT_ID, action: { type: "string", enum: ["approve", "reject", "hide", "lock", "unlock", "ban"] } },
      required: ["short_id", "action"],
    },
    async run({ session: { workspace }, args }) {
      const [it] = await findItems(workspace.id, [String(args.short_id)]);
      if (!it!.portalState) bad(`${it!.shortId} wasn't posted on the public ideas page.`);
      ok(await moderate(it!.id, args.action as Parameters<typeof moderate>[1]));
      return { ok: true, short_id: it!.shortId, action: args.action };
    },
  }),
  appTool({
    name: "decide_suggestion",
    writes: true,
    description: "Answer yes or no to a suggestion of Crumb's reviewer from list_waiting_on_me. Yes makes exactly the change it names. Yes to a merge can email the customer whose request is folded in.",
    input: { properties: { suggestion_id: { type: "string" }, yes: { type: "boolean" } }, required: ["suggestion_id", "yes"] },
    async run({ session: { workspace, user }, args }) {
      return { ok: true, result: ok(await decideProposal(workspace, user, uuid(args.suggestion_id, "suggestion_id"), args.yes === true)).status };
    },
  }),
  appTool({
    name: "ask_crumb",
    writes: true,
    description: "Ask a question about all of the workspace's feedback or product usage and get an answer that names the requests behind it, like Ask in the app. Good for totals and themes across many requests. Uses one of the workspace's AI actions.",
    input: { properties: { question: { type: "string", description: "Up to 500 characters." } }, required: ["question"] },
    async run({ session: { workspace, user }, args, link }) {
      const r = ok(await askAny(workspace, user, String(args.question)));
      return { answer: r.answer, requests: r.citations.map(c => ({ short_id: c.shortId, title: c.title, link: link(`/thread/${c.shortId}`) })), metric: r.metric, days: r.windowDays };
    },
  }),
];
