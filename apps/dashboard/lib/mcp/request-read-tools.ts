import "server-only";
import { and, asc, eq, inArray, ne, notInArray } from "drizzle-orm";
import { db, initiatives, items, queues, tags, workspaceUsers } from "@crumb/db";
import { STATUS_LABELS } from "@crumb/ui";
import { loadPendingCaptures } from "@/app/(app)/inbox/captures";
import { loadSetup, loadView } from "@/app/(app)/inbox/load";
import { shownColumns, valueOf, type Column } from "@/app/(app)/inbox/columns";
import { askKey, scorer, shownSort, type Setup } from "@/app/(app)/inbox/view";
import { cleanColumns, isColumnSort, readFilters, viewQuery, withFilters, rowDueMs, type InboxFilters, type SortMode, type Tab } from "@/app/(app)/inbox/view-query";
import { loadThread } from "@/app/(app)/thread/[shortId]/load";
import { listDuplicateCandidates, mergeNotice } from "@/app/(app)/thread/[shortId]/actions";
import type { Session } from "@/lib/auth";
import { listFields } from "@/lib/custom-fields-db";
import { ticketDoneUntold, untoldRequests } from "@/lib/items/untold";
import { tellList, type TellPerson } from "@/lib/items/mutations";
import { loopTurn, waitingSince } from "@/lib/loop";
import { loadNeedsYou } from "@/lib/needs-you";
import { can, may } from "@/lib/permissions";
import { approvalQueue } from "@/lib/portal/server";
import { loadUnsorted } from "@/lib/signals/evidence";
import { ME, NONE, opOf, opsFor, type Cond, type Field } from "@/lib/views/query";
import { appTool, bad, codeOf, findItems, findTeammate, text, usd, type Args } from "./app-session";
import { findView } from "./views";

// Reading requests the way the Inbox and a request's page show them.

export const TABS = { to_answer: "yours", colleagues: "others", waiting_on_customer: "waiting", closed: "closed", my_open: "mine", all: "all", ticket_done_not_told: "eng-done" } as const;
const PLAIN_SORTS = ["newest", "revenue", "pipeline", "score"];
export const SORT = {
  type: "string",
  description: "Default newest, which puts the answer that is due first at the top of to_answer. revenue ranks by ARR weighted by how many ask, severity and wait. Or a column that can be sorted, by name: ARR is the strict order, and there are the workspace's score, Customers asking, Renewal and its own number and date fields. list_workspace_options has them.",
};
export const REVERSE = { type: "boolean", description: "Turn a column's sort around: the lowest first, or the latest renewal first." };
export const COLUMNS = { type: "array", items: { type: "string" }, maxItems: 100, description: "The columns the table shows beside the request, by name, from list_workspace_options. Leave it out for the usual ones." };
const SHORT_ID = { type: "string", description: "The request's short id, e.g. FB-42." };

// Labels carry typographic quotes ("Won’t ship"), an assistant types plain ones.
const same = (s: unknown) => String(s ?? "").trim().toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"');

/** One filter condition as an assistant writes it, turned into the Inbox's own. */
export function readCond(raw: unknown, fields: readonly Field[], arrHidden: boolean): Cond {
  const c = (raw && typeof raw === "object" ? raw : {}) as { field?: unknown; op?: unknown; value?: unknown };
  const want = same(c.field) || bad("Every filter needs a field.");
  const field = fields.find(f => same(f.id) === want) ?? fields.find(f => same(f.label) === want)
    ?? bad(`No filter "${String(c.field)}". Use one of: ${fields.map(f => f.label).join(", ")}.`);
  if (field.arr && arrHidden) bad("This person's role can't see ARR, so requests can't be filtered by it.");
  const op = opOf(field.kind, c.op === undefined ? opsFor(field.kind)[0]!.value : String(c.op))
    ?? bad(`${field.label} takes these ops: ${opsFor(field.kind).map(o => `${o.value} (${o.label})`).join(", ")}.`);
  if (op.needs === null) return { f: field.id, op: op.value, v: null };
  if (op.needs === "number") return { f: field.id, op: op.value, v: typeof c.value === "number" ? c.value : bad(`${field.label} needs a number.`) };
  if (op.needs !== "picks") return { f: field.id, op: op.value, v: text(c.value) ?? bad(`${field.label} needs text.`) };
  const picks = (Array.isArray(c.value) ? c.value : [c.value]).map(v => {
    const s = same(v);
    if (!s) return bad(`${field.label} needs a value.`);
    const hit = field.options!.find(o => same(o.value) === s) ?? field.options!.find(o => same(o.label) === s);
    const some = field.options!.slice(0, 30).map(o => o.label).join(", ");
    return hit?.value ?? bad(`${field.label} has no "${String(v)}". Use one of: ${some}${field.options!.length > 30 ? ", …" : ""}.`);
  });
  return { f: field.id, op: op.value, v: picks };
}

/** A column by the name people see, or by its id. */
function findColumn(raw: unknown, setup: Pick<Setup, "columns" | "arrHidden">, of: readonly Column[] = setup.columns): Column {
  const want = same(raw);
  const hit = of.find(c => c.id === want) ?? of.find(c => same(c.label) === want);
  if (!hit && setup.arrHidden && (want === "arr" || want === "open pipeline")) bad("This person's role can't see ARR.");
  return hit ?? bad(`No column "${String(raw)}"${of === setup.columns ? "" : " to sort by"}. Use one of: ${of.map(c => c.label).join(", ")}.`);
}
const readSort = (raw: unknown, setup: Pick<Setup, "columns" | "arrHidden">): SortMode =>
  (PLAIN_SORTS.includes(same(raw)) ? same(raw) as SortMode : findColumn(raw, setup, setup.columns.filter(c => c.sort)).sort!);
/** A sort in the words a call takes. */
export const sortName = (sort: SortMode, setup: Pick<Setup, "columns">): string => (PLAIN_SORTS.includes(sort) ? sort : setup.columns.find(c => c.sort === sort)?.label ?? "newest");

/** What the table's columns say about a request, by their names. Amounts are US dollars. */
function columnsOut(r: Parameters<typeof valueOf>[0], cols: readonly Column[], score: ReturnType<typeof scorer>, more: Record<string, unknown>) {
  return Object.fromEntries(cols.map(c => {
    if (c.id in more) return [c.label, more[c.id]];
    const v = valueOf(r, c, score);
    if (typeof v !== "number") return [c.label, v];
    return [c.label, c.id === "arr" || c.id === "pipeline" ? v / 100 : c.id === "renewal" || c.id === "created" ? new Date(v).toISOString() : v];
  }));
}

/** The Inbox state in a call's arguments, on top of `base`. What the call leaves out stays as it is there. */
export async function readInbox(session: Session, args: Args, setup: Pick<Awaited<ReturnType<typeof loadSetup>>, "fields" | "arrHidden" | "columns">, base = new URLSearchParams()): Promise<{ params: URLSearchParams; filters: InboxFilters }> {
  const was = readFilters(base), who = text(args.assignee), words = text(args.query) ?? text(base.get("q"));
  const sort = args.sort === undefined ? was.sort : readSort(args.sort, setup);
  if (args.reverse === true && !isColumnSort(sort)) bad("reverse goes with a sort by a column, like ARR.");
  const filters: InboxFilters = {
    tab: args.tab === undefined ? was.tab : TABS[args.tab as keyof typeof TABS] as Tab,
    sort,
    reverse: args.reverse === undefined ? args.sort === undefined && was.reverse : args.reverse === true,
    cols: args.columns === undefined ? was.cols : cleanColumns((args.columns as string[]).map(c => findColumn(c, setup).id)),
    group: args.group === undefined ? was.group : args.group as InboxFilters["group"],
    assignee: !who ? was.assignee : /^nobody$/i.test(who) ? "none" : /^me$/i.test(who) ? ME : (await findTeammate(session, who)).id,
    q: args.filters === undefined ? was.q : { join: args.match === "any" ? "or" : "and", of: (args.filters as unknown[]).map(c => readCond(c, setup.fields, setup.arrHidden)) },
  };
  return { params: withFilters(new URLSearchParams(words ? { q: words } : {}), filters), filters };
}

const person = (p: TellPerson) => ({
  person_id: p.submitterId, name: p.name, account: p.accountName, asked_on: p.shortId, told: p.told,
  can_email: p.how === "email", why_not: p.reason ?? null, link: p.sourceUrl,
});

/** What a delete takes with it. prepare_delete shows it and delete_requests checks that it is still so. */
export async function deletePlan({ workspace, user }: Session, args: Args) {
  if (!may(user, "settings.manage")) bad("Only workspace admins can delete requests.");
  const spam = args.spam === true, withMerged = args.with_merged === true;
  if (spam && withMerged) bad("with_merged doesn't go with spam: it would block everyone who sent one of them.");
  const rows = await findItems(workspace.id, args.short_ids as string[]), ids = rows.map(r => r.id);
  const merged = await db.$count(items, and(eq(items.workspaceId, workspace.id), inArray(items.mergedIntoId, ids), notInArray(items.id, ids)));
  const requests = rows.map(r => ({ short_id: r.shortId, title: r.title })).sort((a, b) => a.short_id.localeCompare(b.short_id));
  return { spam, withMerged, merged, requests, code: codeOf("delete_requests", workspace.id, requests, spam, withMerged, merged) };
}

export const REQUEST_READ_TOOLS = [
  appTool({
    name: "list_inbox",
    description:
      "List requests as the Inbox shows them: by tab, sorted, searched and filtered, with who owns each one, whose turn it is, when the answer is due, the revenue at stake and what Crumb suggests. Tabs: to_answer (the customer waits, and you or nobody owns it), colleagues (the customer waits on a teammate), waiting_on_customer, closed, my_open, all, ticket_done_not_told. Call list_workspace_options for the filter fields and their values, the columns and the sorts. Amounts are US dollars, and null when your role hides ARR.",
    input: {
      properties: {
        view: { type: "string", description: "A saved view's name or id, from list_saved_views. The other arguments change it for this call only." },
        tab: { type: "string", enum: Object.keys(TABS), description: "Default to_answer." },
        sort: SORT,
        reverse: REVERSE,
        columns: { ...COLUMNS, description: `${COLUMNS.description} Each request then has their values under columns.` },
        assignee: { type: "string", description: "A teammate's email, \"me\" or \"nobody\"." },
        query: { type: "string", description: "Text to search for." },
        filters: {
          type: "array", maxItems: 20, items: { type: "object" },
          description: "Conditions like {\"field\": \"Status\", \"op\": \"is\", \"value\": [\"Open\"]} or {\"field\": \"ARR\", \"op\": \"min\", \"value\": 50000}. Leave op out for the field's first one.",
        },
        match: { type: "string", enum: ["all", "any"], description: "Whether every filter must hold or one is enough. Default all." },
        include_merged: { type: "boolean", description: "Also list requests that were merged into another one." },
        limit: { type: "integer", description: "Max rows (default 25, max 100)." },
        offset: { type: "integer", description: "Rows to skip: next_offset from the previous call." },
      },
    },
    async run({ session, args, link }) {
      const setup = await loadSetup(session);
      const base = args.view === undefined ? undefined : new URLSearchParams((await findView(session, "inbox", args.view)).query);
      const { params, filters } = await readInbox(session, args, setup, base);
      const limit = Math.min(Math.max(1, Number(args.limit ?? 25)), 100);
      const offset = Math.max(0, Number(args.offset ?? 0));
      const view = await loadView(session, setup, askKey(params, args.include_merged === true, false), offset, limit);
      const name = new Map(setup.people.map(p => [p.id, p.name]));
      const team = new Map((setup.fields.find(f => f.id === "team")?.options ?? []).map(o => [o.value, o.label]));
      const show = !setup.arrHidden;
      const cols = filters.cols && shownColumns(setup.columns, filters.cols);
      const score = scorer(setup.scoring, Date.now());
      const qs = viewQuery(params);
      const count = (tab: Tab) => view.stats[`tab.${tab}`] ?? 0;
      return {
        total: view.total,
        next_offset: offset + view.rows.length < view.total ? offset + view.rows.length : null,
        sorted_by: sortName(shownSort(filters.sort, setup), setup),
        open_in_inbox: link(`/inbox${qs && `?${qs}`}`),
        tab_counts: Object.fromEntries(Object.entries(TABS).map(([k, t]) => [k, count(t)])),
        requests: view.rows.map(r => {
          const due = rowDueMs(r);
          const turn = loopTurn(r);
          return {
            short_id: r.shortId, title: r.title, preview: r.preview, type: r.type, status: r.status, source: r.source,
            account: r.accountName, submitter: r.submitterName,
            assignee: r.assigneeId ? name.get(r.assigneeId) ?? null : null, team: r.queueId ? team.get(r.queueId) ?? null : null,
            turn: turn === "yours" ? "team" : turn === "waiting" ? "customer" : "closed",
            waiting_since: turn === "yours" ? waitingSince(r) : null,
            answer_due_at: due === null ? null : new Date(due).toISOString(), late: due !== null && due <= Date.now(),
            arr_at_stake_usd: usd(r.arrAtStakeCents, show), accounts_asking: r.reachAccounts,
            open_pipeline_usd: setup.pipelineOn ? usd(r.pipeline.pipelineOpenArrCents, show) : undefined,
            tags: r.tags, roadmap_item: r.initiativeName, severity: r.aiSeverity, sentiment: r.aiSentiment,
            ticket_status: r.externalStatus, merged_requests: r.mergedCount, is_duplicate: r.mergedIntoId !== null,
            suggested_owner: r.aiSuggestedAssignee?.name ?? null, suggested_roadmap_item: r.suggestion?.initiativeName ?? null,
            created_at: r.createdAtIso, link: link(`/thread/${r.shortId}`),
            ...(cols ? { columns: columnsOut(r, cols, score, {
              item: r.initiativeName, status: r.status, owner: r.assigneeId ? name.get(r.assigneeId) ?? null : null,
              due: due === null ? r.lastExternalReplyAtIso ?? r.createdAtIso : new Date(due).toISOString(),
            }) } : {}),
          };
        }),
      };
    },
  }),
  appTool({
    name: "get_item_context",
    description:
      "Everything around one request that get_item leaves out: revenue at stake and how many accounts ask, renewal and churn risk, deals, team, reminder, product area, roadmap item, custom fields, linked tickets, reviews added as evidence, a possible duplicate, files, chat transcript, the page and device it came from with its error log, the session recording's summary, votes, and whether a reply or a status change would email the customer. Use get_item for the words and replies. Amounts are US dollars, and null when your role hides ARR.",
    input: { properties: { short_id: SHORT_ID }, required: ["short_id"] },
    async run({ session: { workspace, user }, args, link }) {
      const [it] = await findItems(workspace.id, [String(args.short_id)]);
      const d = (await loadThread(workspace, it!.shortId, may(user, "requests.edit"))) ?? bad("not_found");
      const show = can(user.perms, "arr.view");
      const page = link(`/thread/${it!.shortId}`);
      const defs = new Map(d.fields.defs.map(f => [f.id, f.label]));
      return {
        short_id: it!.shortId, title: d.item.title, type: d.item.type, status: d.item.status, link: page,
        translation: d.item.titleTranslated ? { from: d.item.detectedLang, title: d.item.titleTranslated, body: d.item.bodyTranslated } : null,
        came_from: { source: d.item.source ?? "widget", link: d.item.sourceUrl, page: d.item.context },
        account: {
          name: d.account.name, arr_usd: usd(d.account.arrCents, show), renewal: d.account.renewal,
          churn_risk: d.account.risk && { level: d.account.risk.word, why: d.account.risk.why },
        },
        demand: {
          arr_at_stake_usd: usd(d.merge.combinedArrCents, show), accounts: d.merge.accountCount, people: d.merge.followerCount,
          merged_requests: d.merge.mergedCount, locations: d.impact?.locations, votes: d.portal && { votes: d.portal.votes, accounts: d.portal.voterAccounts },
        },
        score: d.score && (show || !d.score.usesRevenue) ? { name: d.score.name, value: d.score.value, formula: d.score.formula } : null,
        merged_into: d.merge.mergedInto && { short_id: d.merge.mergedInto.shortId, title: d.merge.mergedInto.title },
        possible_duplicate: d.merge.pendingSuggestion && {
          short_id: d.merge.pendingSuggestion.candidateShortId, title: d.merge.pendingSuggestion.candidateTitle, similarity: d.merge.pendingSuggestion.similarity,
        },
        assignee: d.assignee?.name ?? null,
        team: d.queue?.options.find(o => o.value === d.queue!.id)?.label ?? null,
        answer_due_at: d.queue?.dueAt ? new Date(d.queue.dueAt).toISOString() : null,
        remind_on: d.promise,
        product_area: d.area.options.find(o => o.id === d.area.current)?.label ?? null,
        roadmap_item: d.initiative?.name ?? null,
        suggested_roadmap_item: d.suggestion && { name: d.suggestion.initiativeName, why: d.suggestion.reason },
        fields: Object.fromEntries(Object.entries(d.fields.values).map(([id, v]) => [defs.get(id) ?? id, v])),
        tickets: d.item.tickets.map(t => ({ tool: t.provider, key: t.key, url: t.url, status: t.status, done: t.done, release: t.release })),
        automation: d.route && { goes_to: d.route.lane, rule: d.route.decision?.rule ?? null, stopped_because: d.route.decision?.stopped ?? null },
        ai_fix: d.fix?.latest && { status: d.fix.latest.status, why: d.fix.latest.why, summary: d.fix.latest.summary, pull_request: d.fix.latest.prUrl },
        deals: d.pipeline && {
          open_usd: usd(d.pipeline.pipelineOpenArrCents, show), won_usd: usd(d.pipeline.pipelineWonArrCents, show),
          linked: d.pipeline.linked.map(x => ({ name: x.name, account: x.accountName, stage: x.stage, amount_usd: usd(x.amountCents, show), closes: x.closeDate })),
        },
        records: d.linkedRecords,
        reviews: (d.evidence ?? []).map(e => ({ id: e.id, source: e.source, rating: e.rating, title: e.title, text: e.text, author: e.author, version: e.version, url: e.url, at: e.atIso })),
        files: d.messages.flatMap(m => m.attachments.map(a => ({ name: a.filename, type: a.contentType, bytes: a.sizeBytes, from: m.authorName }))),
        chats: (d.chats ?? []).map(c => ({ channel: c.channel, handed_off: c.handedOff, why: c.handoffReason, at: c.at, lines: c.lines.map(l => ({ from: l.role, text: l.body, at: l.at })) })),
        page_log: d.pageLogs?.slice(-50) ?? [],
        used_before: d.usageBreadcrumb ?? [],
        recording: d.replay && can(user.perms, "recordings.view") ? { summary: d.replay.summary, highlights: d.replay.highlights, seconds: d.replay.durationMs && Math.round(d.replay.durationMs / 1000), watch: page } : null,
        customer_was_told: d.notices.map(n => ({ kind: n.kind, status: n.toStatus, at: n.at })),
        decisions: d.events.filter(e => e.reason || e.ownerName).map(e => ({ status: e.toStatus, reason: e.reason, decided_by: e.ownerName ?? e.byName, at: e.at })),
        would_email: { reply: d.notifyPlan.replies, status_change: d.notifyPlan.status, merged_customers: d.mergedReach },
        portal_post: d.portal && { state: d.portal.state, locked: d.portal.locked, flags: d.portal.flags },
      };
    },
  }),
  appTool({
    name: "list_workspace_options",
    description: "The names other tools take: teammates (with email), teams, tags, roadmap items, statuses, the custom fields on requests with their choices, and the filters, columns and sorts list_inbox understands.",
    async run({ session }) {
      const ws = session.workspace.id;
      const [setup, people, teams, tagRows, roadmap, fields] = await Promise.all([
        loadSetup(session),
        db.select({ name: workspaceUsers.name, email: workspaceUsers.email, role: workspaceUsers.role }).from(workspaceUsers).where(eq(workspaceUsers.workspaceId, ws)).orderBy(asc(workspaceUsers.name)),
        db.select({ name: queues.name, reply_target_hours: queues.replyTargetHours }).from(queues).where(eq(queues.workspaceId, ws)).orderBy(asc(queues.name)),
        db.select({ name: tags.name }).from(tags).where(eq(tags.workspaceId, ws)).orderBy(asc(tags.name)),
        db.select({ short_id: initiatives.shortId, name: initiatives.name }).from(initiatives).where(and(eq(initiatives.workspaceId, ws), ne(initiatives.status, "parked"))).orderBy(asc(initiatives.name)),
        listFields(ws, "item"),
      ]);
      return {
        you: { name: session.user.name, email: session.user.email },
        teammates: people, teams, tags: tagRows.map(t => t.name), roadmap_items: roadmap,
        statuses: STATUS_LABELS,
        request_fields: fields.map(f => ({ name: f.label, type: f.type, choices: f.options.length ? f.options : undefined })),
        inbox_columns: setup.columns.map(c => c.label),
        inbox_sorts: ["newest", ...(setup.arrHidden ? [] : ["revenue"]), ...setup.columns.filter(c => c.sort).map(c => c.label)],
        inbox_filters: setup.fields.filter(f => !(f.arr && setup.arrHidden)).map(f => ({
          field: f.label, ops: opsFor(f.kind).map(o => ({ op: o.value, means: o.label })),
          // A workspace can have thousands of customers: any account name works there.
          values: f.id === "customer" ? "An account name from list_accounts." : f.options?.map(o => (o.value === NONE ? `${o.label} (${NONE})` : o.label)),
        })),
      };
    },
  }),
  appTool({
    name: "find_duplicates",
    description: "Find requests that ask for the same thing as this one, most alike first, and who would be emailed if this one were merged into another. Changes nothing.",
    input: { properties: { short_id: SHORT_ID }, required: ["short_id"] },
    async run({ session: { workspace }, args }) {
      const [it] = await findItems(workspace.id, [String(args.short_id)]);
      const [found, notice] = await Promise.all([listDuplicateCandidates(it!.shortId), mergeNotice(it!.shortId)]);
      if (!found.ok) return bad(found.error);
      return {
        short_id: it!.shortId, title: it!.title,
        similar: found.candidates.map(c => ({ short_id: c.shortId, title: c.title, status: c.status, similarity: c.similarity })),
        if_merged: notice.ok ? {
          emails: notice.plan.willEmail ? `${notice.name} at ${notice.accountName}` : null,
          why_not: notice.plan.willEmail ? null : notice.plan.reason,
          requests_that_move_along: notice.carried ?? 0,
        } : null,
      };
    },
  }),
  appTool({
    name: "list_untold",
    description: "Customers who still have to hear the outcome: shipped requests where someone who asked wasn't told, and open requests whose ticket is done. Pass a short_id to see everyone to tell about one shipped or declined request. can_email says who Crumb may email. The others asked in another tool and are answered there by a person.",
    input: { properties: { short_id: SHORT_ID } },
    async run({ session: { workspace }, args, link }) {
      if (args.short_id) {
        const [it] = await findItems(workspace.id, [String(args.short_id)]);
        const list = (await tellList(workspace.id, it!.shortId)) ?? bad("not_found");
        return { short_id: it!.shortId, title: it!.title, status: list.status, people: list.people.map(person) };
      }
      const [shipped, done] = await Promise.all([untoldRequests(workspace.id), ticketDoneUntold(workspace.id)]);
      return {
        shipped: shipped.rows.map(r => ({ short_id: r.shortId, title: r.title, people: r.people.map(person) })),
        more_shipped: shipped.more,
        ticket_done: done.map(r => ({ short_id: r.shortId, title: r.title, who: r.who, ticket: r.ticket })),
        message_many_at_once: link("/notices"),
      };
    },
  }),
  appTool({
    name: "list_review_queue",
    description: "What waits for a person to sort: messages from connected tools that need an account before they become requests, app reviews and public posts not tied to a request yet (a few per group, with the group's total), and ideas customers posted that wait for approval. Clear them with review_capture, sort_reviews and moderate_post.",
    async run({ session: { workspace, user } }) {
      const [{ captures }, unsorted, posts] = await Promise.all([
        loadPendingCaptures(workspace.id), loadUnsorted(workspace.id), may(user, "requests.edit") ? approvalQueue(workspace.id) : [],
      ]);
      return {
        messages_total: captures.length,
        messages: captures.slice(0, 50).map(c => ({
          capture_id: c.id, source: c.source, from: c.fromName, email: c.fromEmail, subject: c.subject, body: c.body.slice(0, 2000),
          files: c.files.map(f => f.filename), suggested_account: c.suggestedAccountName, confidence: c.suggestedConfidence, at: c.createdAtIso,
        })),
        reviews_total: unsorted.total,
        reviews: unsorted.groups.map(g => ({
          group: g.key, label: g.label, total: g.total,
          newest: g.rows.map(r => ({ id: r.id, source: r.source, rating: r.rating, title: r.title, text: r.text, author: r.author, url: r.url, at: r.atIso })),
        })),
        posts: posts.map(p => ({ short_id: p.shortId, title: p.title, body: p.body, author: p.author, flags: p.flags, at: p.createdAt })),
      };
    },
  }),
  appTool({
    name: "list_waiting_on_me",
    description: "What waits on you, most urgent first: customers to answer, promises that are due, mentions, finished tickets to tell customers about, ideas to approve, and yes-or-no suggestions from Crumb's reviewer (answer those with decide_suggestion). The same list as Waiting on you in the app.",
    async run({ session: { workspace, user }, link }) {
      const list = await loadNeedsYou(workspace, user);
      return {
        total: list.length,
        waiting: list.map(n => ({
          kind: n.kind, title: n.title, about: n.sub, do: n.action, short_id: n.href.match(/^\/thread\/([A-Z]+-\d+)/)?.[1] ?? null,
          worth: n.worth ?? null, renews_soon: n.soon ?? false, due_at: n.due ? new Date(n.due).toISOString() : null, unassigned: n.nobody ?? false,
          suggestion_id: n.proposal?.id ?? null, at: n.at, link: link(n.href),
        })),
      };
    },
  }),
  appTool({
    name: "prepare_delete",
    description: "See what deleting requests would do, or marking them as spam, which also blocks who sent them. This deletes nothing. It gives the code that delete_requests needs, and a page where the person can do it instead. A deleted request can't be brought back. Admins only.",
    input: {
      properties: {
        short_ids: { type: "array", items: { type: "string" }, maxItems: 50, description: "Up to 50 short ids." },
        spam: { type: "boolean", description: "Mark as spam: also blocks the people who sent them." },
        with_merged: { type: "boolean", description: "Also delete the requests that were merged into these. Without it, those come back as requests of their own. Not with spam." },
      },
      required: ["short_ids"],
    },
    async run({ session, args, link }) {
      const p = await deletePlan(session, args);
      return {
        nothing_deleted_yet: true, spam: p.spam, requests: p.requests,
        ...(p.merged ? { [p.withMerged ? "merged_requests_deleted_too" : "merged_requests_that_come_back"]: p.merged } : {}),
        code: p.code, next: "delete_requests with the same arguments and this code",
        open_to_confirm: link(`/items/delete?ids=${p.requests.map(r => r.short_id).join(",")}${p.spam ? "&spam=1" : ""}`),
      };
    },
  }),
];
