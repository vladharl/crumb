import "server-only";
import { and, asc, count, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  db, items, accounts, accountUsers, workspaceUsers, initiatives, initiativeSuggestions, queues, productLines, tags,
} from "@crumb/db";
import { statusLabel } from "@crumb/ui";
import { filterable } from "@/lib/account-filters";
import { maskArrDeep } from "@/lib/arr-mask";
import { itemArrSql, itemReachSql } from "@/lib/asker-sql";
import type { Session } from "@/lib/auth";
import type { FieldDef } from "@/lib/custom-fields";
import { listFields } from "@/lib/custom-fields-db";
import { filterCohorts } from "@/lib/integrations/analytics/cohorts";
import { lastTurnSideSql } from "@/lib/loop-sql";
import { can } from "@/lib/permissions";
import { getPerms } from "@/lib/permissions-server";
import { EMPTY_PIPELINE } from "@/lib/pipeline";
import { workspaceHasPipeline } from "@/lib/pipeline-db";
import { pipelineJsonSql, readPipeline } from "@/lib/pipeline-sql";
import { clientScoring, scoreFields } from "@/lib/scoring-config";
import { itemSearchText } from "@/lib/search";
import { active, isGroup, type Cond, type Query } from "@/lib/views/query";
import type { InboxRow } from "./InboxTable";
import { foundIds, mentionIds } from "./search-ids";
import { readAsk, shownSort, viewOf, PAGE, type Ask, type InboxPage, type PickedRow, type Setup, type ViewRow } from "./view";
import { inboxColumns } from "./columns";
import { inboxFields } from "./view-query";
import { cut } from "@/lib/cut";

/**
 * A workspace with up to this many requests gets all its rows at once, and
 * every filter answers in the browser. A bigger one gets a page at a time.
 */
const SEND_ALL = Number(process.env.CRUMB_INBOX_SEND_ALL ?? 300);
/** The longest page. Past it, narrow the view. */
const MAX_TAKE = 5000;

/** The accounts of the requests merged into the outer `items` row. */
const mergedAccountsSql = sql<Array<{ id: string; name: string }> | null>`(
  SELECT jsonb_agg(DISTINCT jsonb_build_object('id', ga.id, 'name', ga.name))
  FROM items g JOIN accounts ga ON ga.id = g.account_id WHERE g.merged_into_id = items.id
)`;

/** Requests with everything their inbox row shows, newest first: all of the workspace's, or the ones in `ids`. */
export async function loadItems(workspaceId: string, usualHours = 24, ids?: string[]): Promise<InboxRow[]> {
  if (ids?.length === 0) return [];
  // Fully-qualified raw refs, NOT ${items.id}/${repliesTbl.*}: inside a raw
  // subquery template drizzle renders interpolated columns unqualified, so
  // ${items.id} -> "id" resolves to replies.id (the inner table's own id)
  // instead of the outer item — silently making every reply count 0.
  const replyCount = sql<number>`(
    SELECT COUNT(*)::int FROM replies
    WHERE replies.item_id = items.id AND replies.internal = false
  )`.as("reply_count");

  // Whose turn is it: who moved last. A vendor reply, a status email the
  // customer got, or Set aside -> the loop is waiting on the customer; a
  // customer reply (or nothing yet) -> the loop is on you. lib/loop-sql.ts
  // builds it, lib/loop.ts reads it.
  const lastReplySide = lastTurnSideSql(items.id).as("last_reply_side");

  // Epoch ms (double precision -> JS number) of the latest non-internal reply,
  // so "waiting since" doesn't depend on driver timestamp parsing inside a raw
  // subquery.
  const lastExternalReplyMs = sql<number | null>`(
    SELECT (EXTRACT(EPOCH FROM MAX(r.created_at)) * 1000)::double precision
    FROM replies r
    WHERE r.item_id = items.id AND r.internal = false
  )`.as("last_external_reply_ms");

  // Epoch ms of the newest notification the customer actually got (the loop
  // ledger): "Eng done, not told" compares it with the ticket's last sync.
  const lastNotifiedMs = sql<number | null>`(
    SELECT (EXTRACT(EPOCH FROM MAX(cn.sent_at)) * 1000)::double precision
    FROM customer_notifications cn
    WHERE cn.item_id = items.id
  )`.as("last_notified_ms");

  // Whether a vendor has ever answered (lights the trail's "Answered" crumb —
  // lastReplySide alone can't tell, since a later customer reply masks it).
  const vendorReplied = sql<boolean>`EXISTS (
    SELECT 1 FROM replies r
    WHERE r.item_id = items.id AND r.internal = false AND r.workspace_user_id IS NOT NULL
  )`.as("vendor_replied");

  // One-line inbox preview: the AI summary when triage produced one, else a
  // whitespace-collapsed snippet of the body. LEFT(…, 141) caps it in SQL so
  // full bodies never ship to the client; the mapper turns char 141 into "…".
  // ('\\s' because a single backslash in this template degrades to plain "s".)
  const preview = sql<string | null>`
    NULLIF(LEFT(regexp_replace(COALESCE(items.ai_summary, items.body), '\\s+', ' ', 'g'), 141), '')
  `.as("preview");

  // Search blob for the inbox search box (lib/search). Never displayed, only
  // fuzzy-matched on the client, so it ships full bodies and replies. A page of
  // rows was searched on the server and goes without.
  const searchText = (ids ? sql<string>`''` : itemSearchText).as("search_text");

  // Auto-categorize tags (Autopilot): the item's tag names as a text[], for the
  // inbox chips + search. Fully-qualified refs inside the correlated subquery so
  // drizzle doesn't render item_tags.item_id unqualified (see CLAUDE memory).
  const tagNames = sql<string[]>`(
    SELECT COALESCE(array_agg(tags.name ORDER BY tags.name), '{}')
    FROM item_tags
    JOIN tags ON tags.id = item_tags.tag_id
    WHERE item_tags.item_id = items.id
  )`.as("tag_names");

  // The submitter's product analytics cohorts (selected ones), for the cohort filter.
  const cohortIds = sql<string[]>`(
    SELECT COALESCE(array_agg(cohort_members.cohort_id::text), '{}')
    FROM cohort_members
    JOIN cohorts ON cohorts.id = cohort_members.cohort_id AND cohorts.selected
    WHERE cohort_members.account_user_id = items.submitter_id
  )`.as("cohort_ids");

  // Suggested-initiative join: aliasing initiatives a second time so the
  // primary join (current assignment) and the secondary join (AI guess)
  // don't collide.
  const sugInit = alias(initiatives, "sug_init");
  // Suggested-assignee join (AI triage): a second alias of workspace_users so
  // it doesn't collide with the current-assignee join above.
  const aiAsg = alias(workspaceUsers, "ai_asg");
  // Count of duplicates folded into this item (feature 4). Fully-qualified raw
  // refs for the same reason as reply_count above.
  const mergedCount = sql<number>`(
    SELECT COUNT(*)::int FROM items dups
    WHERE dups.merged_into_id = items.id
  )`.as("merged_count");

  // ARR at stake (revenue priority): summed ARR of the DISTINCT accounts asking
  // for this item — itself plus any duplicates merged into it. Mirrors the
  // thread's merge-group ARR (loadMergeGroup) so the inbox and thread agree;
  // DISTINCT so two dupes from one account don't double-count. ::bigint because
  // a portfolio sum can exceed int4 (~$21M); the mapper Number()s it.
  // Rolled up through the account hierarchy (location, account, parent) so
  // nothing counts twice: crumb_accounts_arr, migration 0092.
  const arrAtStake = sql<string>`${itemArrSql(sql`items`)}`.as("arr_at_stake");

  // Reach: how many distinct accounts are asking (the merge group's account
  // count; a location counts as its billing account, as in Insights). Drives
  // the "N accounts" signal and the reach multiplier.
  const reachAccounts = sql<number>`${itemReachSql(sql`items`)}`.as("reach_accounts");

  const mergedAccounts = mergedAccountsSql.as("merged_accounts");

  const rows = await db
    .select({
      id: items.id,
      shortId: items.shortId,
      title: items.title,
      preview,
      searchText,
      type: items.type,
      status: items.status,
      source: items.source,
      sourceUrl: items.sourceUrl,
      tags: tagNames,
      assigneeId: items.assigneeId,
      queueId: items.queueId,
      lane: items.lane,
      lineId: sql<string | null>`crumb_area_line(${items.productAreaId})`,
      replyDueAt: items.replyDueAt,
      teamHours: queues.replyTargetHours,
      createdAt: items.createdAt,
      accountId: items.accountId,
      accountName: accounts.name,
      accountArrCents: accounts.arrCents,
      accountFields: accounts.customValues,
      itemFields: items.customValues,
      cohortIds,
      arrAtStake,
      reachAccounts,
      mergedAccounts,
      pipeline: pipelineJsonSql.as("pipeline"),
      submitterName: accountUsers.name,
      // The Install page's Try-it preview, by the address mintTestToken signs
      // (preview+<teammate id>@<slug>.invalid): it still tells the preview
      // apart once account mapping renames the test account. Not every
      // .invalid address: Slack and email captures without one use them too.
      previewSubmitter: sql<boolean>`(account_users.email ILIKE 'preview+%.invalid')`,
      assigneeInitials: workspaceUsers.initials,
      replyCount,
      lastReplySide,
      lastExternalReplyMs,
      vendorReplied,
      externalProvider: items.externalProvider,
      externalStatus: items.externalStatus,
      externalSyncedAt: items.externalSyncedAt,
      lastNotifiedMs,
      initiativeId: items.initiativeId,
      initiativeName: initiatives.name,
      initiativeColor: initiatives.color,
      suggestionId: initiativeSuggestions.id,
      suggestionInitiativeId: initiativeSuggestions.initiativeId,
      suggestionConfidence: initiativeSuggestions.confidence,
      suggestionReason: initiativeSuggestions.reason,
      suggestionInitiativeName: sugInit.name,
      suggestionInitiativeColor: sugInit.color,
      // AI triage (feature 3)
      aiSeverity: items.aiSeverity,
      aiSentiment: items.aiSentiment,
      aiTriageReason: items.aiTriageReason,
      aiSuggestedAssigneeId: items.aiSuggestedAssigneeId,
      aiSuggestedAssigneeInitials: aiAsg.initials,
      aiSuggestedAssigneeName: aiAsg.name,
      // Merge (feature 4)
      mergedIntoId: items.mergedIntoId,
      mergedCount,
    })
    .from(items)
    .innerJoin(accounts, eq(accounts.id, items.accountId))
    .innerJoin(accountUsers, eq(accountUsers.id, items.submitterId))
    .leftJoin(workspaceUsers, eq(workspaceUsers.id, items.assigneeId))
    .leftJoin(queues, eq(queues.id, items.queueId))
    .leftJoin(initiatives, eq(initiatives.id, items.initiativeId))
    .leftJoin(initiativeSuggestions, and(
      eq(initiativeSuggestions.itemId, items.id),
      eq(initiativeSuggestions.status, "pending"),
    ))
    .leftJoin(sugInit, eq(sugInit.id, initiativeSuggestions.initiativeId))
    .leftJoin(aiAsg, eq(aiAsg.id, items.aiSuggestedAssigneeId))
    .where(and(eq(items.workspaceId, workspaceId), ids ? inArray(items.id, ids) : undefined))
    .orderBy(desc(items.createdAt), asc(items.id));

  return rows.map(r => ({
    id: r.id,
    shortId: r.shortId,
    title: r.title,
    preview: r.preview === null ? null : r.preview.length > 140 ? cut(r.preview, 140).trimEnd() + "…" : r.preview,
    // Append tag names and the status as people read it ("set aside", not
    // "deferred") so the fuzzy search box matches on them too.
    searchText: [r.searchText ?? "", ...(r.tags ?? []), statusLabel(r.status).toLowerCase()].join(" ").trim(),
    type: r.type,
    status: r.status,
    source: r.source,
    sourceUrl: r.sourceUrl,
    tags: r.tags ?? [],
    assigneeId: r.assigneeId,
    queueId: r.queueId,
    lane: r.lane,
    lineId: r.lineId,
    replyDueAtIso: r.replyDueAt?.toISOString() ?? null,
    targetHours: r.teamHours ?? usualHours,
    createdAtIso: r.createdAt.toISOString(),
    accountId: r.accountId,
    mergedAccounts: r.mergedAccounts ?? undefined,
    accountName: r.accountName,
    accountArrCents: Number(r.accountArrCents),
    accountFields: r.accountFields ?? {},
    itemFields: r.itemFields ?? {},
    cohorts: r.cohortIds ?? [],
    arrAtStakeCents: Number(r.arrAtStake),
    reachAccounts: r.reachAccounts,
    pipeline: readPipeline(r.pipeline),
    submitterName: r.submitterName,
    previewSubmitter: r.previewSubmitter,
    assigneeInitials: r.assigneeInitials,
    replyCount: r.replyCount,
    lastReplySide: r.lastReplySide,
    lastExternalReplyAtIso: r.lastExternalReplyMs === null ? null : new Date(r.lastExternalReplyMs).toISOString(),
    vendorReplied: r.vendorReplied,
    externalProvider: r.externalProvider,
    externalStatus: r.externalStatus,
    externalSyncedAtIso: r.externalSyncedAt?.toISOString() ?? null,
    lastNotifiedAtIso: r.lastNotifiedMs === null ? null : new Date(r.lastNotifiedMs).toISOString(),
    initiativeId: r.initiativeId,
    initiativeName: r.initiativeName,
    initiativeColor: r.initiativeColor,
    suggestion: r.suggestionId && r.suggestionInitiativeId ? {
      id: r.suggestionId,
      initiativeId: r.suggestionInitiativeId,
      initiativeName: r.suggestionInitiativeName ?? "",
      initiativeColor: r.suggestionInitiativeColor,
      confidence: r.suggestionConfidence ?? 0,
      reason: r.suggestionReason,
    } : null,
    aiSeverity: r.aiSeverity,
    aiSentiment: r.aiSentiment,
    aiTriageReason: r.aiTriageReason,
    aiSuggestedAssignee: r.aiSuggestedAssigneeId && r.aiSuggestedAssigneeInitials ? {
      id: r.aiSuggestedAssigneeId,
      initials: r.aiSuggestedAssigneeInitials,
      name: r.aiSuggestedAssigneeName ?? "",
    } : null,
    mergedIntoId: r.mergedIntoId,
    mergedCount: r.mergedCount,
  }));
}


// What a view reads beyond the columns every row has (lightRows).
type Needs = Partial<Record<"arr" | "pipeline" | "customers" | "tags" | "cohorts" | "lines" | "fields", boolean>>;

const condsOf = (q: Query): Cond[] => q.of.flatMap(p => (isGroup(p) ? p.of : [p]));

function needsOf(ask: Ask, s: Setup): Needs {
  const on = new Set(condsOf(active(ask.filters.q, s.fields, s.arrHidden).q).map(c => c.f));
  const sort = shownSort(ask.filters.sort, s);
  const ranked = sort !== "newest";
  return {
    arr: ranked || on.has("reach"),
    pipeline: sort === "pipeline" || sort === "score" || sort === "renewal" || on.has("deals") || on.has("closes") || on.has("renewal"),
    customers: on.has("customer"),
    tags: on.has("tag"),
    cohorts: on.has("cohort"),
    lines: on.has("product"),
    fields: sort === "score" || sort.startsWith("cf.") || [...on].some(f => f.startsWith("cf.")),
  };
}

const iso = (ms: number | string | null) => (ms === null ? null : new Date(Number(ms)).toISOString());

type Base = {
  id: string; short_id: string; type: string; status: string; assignee_id: string | null; queue_id: string | null; lane: string | null; area_id: string | null;
  due_ms: number | null; created_ms: number; account_id: string; submitter_id: string; merged_into_id: string | null; initiative_id: string | null; ai_severity: string | null;
  external_provider: string | null; external_status: string | null; synced_ms: number | null; fields: InboxRow["itemFields"] | null;
  side: InboxRow["lastReplySide"]; last_ms: number | null; answered: boolean; told_ms: number | null;
};

/**
 * Every request of the workspace, newest first, with only what a view filters,
 * sorts and counts by. It says the same as loadItems (inbox-page.test.ts holds
 * them together), but it reads each table once instead of once per row, and
 * leaves out what `needs` doesn't ask for.
 */
export async function lightRows(workspaceId: string, usualHours = 24, needs: Needs = {}): Promise<ViewRow[]> {
  const ms = (c: SQL) => sql`(extract(epoch from ${c}) * 1000)::double precision`;
  const mine = sql`(select id from items where workspace_id = ${workspaceId})`;
  const rows = async <T>(on: boolean | undefined, q: SQL) => (on ? (await db.execute(q)) as unknown as T[] : []);
  const [base, accts, teams, groups, tagRows, cohortRows, lines] = await Promise.all([
    // The turn is the rule of lastTurnSideSql (lib/loop-sql).
    rows<Base>(true, sql`
      with r as (
        select item_id, max(created_at) last_at,
          max(created_at) filter (where workspace_user_id is not null) vendor_at,
          max(created_at) filter (where workspace_user_id is null) customer_at
        from replies where internal = false and item_id in ${mine} group by item_id
      ), cn as (
        select item_id, max(sent_at) told_at from customer_notifications where item_id in ${mine} group by item_id
      ), se as (
        select item_id, max(at) aside_at from status_events where to_status = 'deferred' and item_id in ${mine} group by item_id
      )
      select i.id, i.short_id, i.type, i.status, i.assignee_id, i.queue_id, i.lane, i.product_area_id area_id, i.account_id, i.submitter_id,
        i.merged_into_id, i.initiative_id, i.ai_severity, i.external_provider, i.external_status,
        ${ms(sql`i.reply_due_at`)} due_ms, ${ms(sql`i.created_at`)} created_ms, ${ms(sql`i.external_synced_at`)} synced_ms,
        ${needs.fields ? sql`i.custom_values` : sql`null`} fields,
        case
          when greatest(r.vendor_at, cn.told_at, se.aside_at) is null and r.customer_at is null then null
          when r.customer_at is null or greatest(r.vendor_at, cn.told_at, se.aside_at) > r.customer_at then 'vendor'
          else 'customer'
        end side,
        ${ms(sql`r.last_at`)} last_ms, r.vendor_at is not null answered, ${ms(sql`cn.told_at`)} told_ms
      from items i
      left join r on r.item_id = i.id left join cn on cn.item_id = i.id left join se on se.item_id = i.id
      where i.workspace_id = ${workspaceId}
      order by i.created_at desc, i.id`),
    rows<{ id: string; name: string; arr: string; fields: InboxRow["accountFields"] | null; stake: string | null; reach: number | null; renewal_ms: number | null }>(true, sql`
      select a.id, a.name, a.arr_cents arr, ${needs.fields ? sql`a.custom_values` : sql`null`} fields,
        ${needs.arr ? sql`crumb_accounts_arr(array[a.id])` : sql`null`} stake, ${needs.arr ? sql`crumb_accounts_count(array[a.id])` : sql`null`} reach,
        ${ms(sql`case when a.renewal_date >= date_trunc('day', now()) then a.renewal_date end`)} renewal_ms
      from accounts a where a.workspace_id = ${workspaceId}`),
    db.select({ id: queues.id, hours: queues.replyTargetHours }).from(queues).where(eq(queues.workspaceId, workspaceId)),
    // Requests that stand for merged ones, or have deals. The rest answer for their own customer alone.
    rows<{ id: string; stake: string; reach: number; merged: InboxRow["mergedAccounts"] | null; pipeline: unknown }>(needs.arr || needs.pipeline || needs.customers, sql`
      select items.id, ${needs.arr ? itemArrSql(sql`items`) : sql`0`} stake, ${needs.arr ? itemReachSql(sql`items`) : sql`1`} reach,
        ${mergedAccountsSql} merged, ${needs.pipeline ? pipelineJsonSql : sql`null`} pipeline
      from items where items.workspace_id = ${workspaceId}
        and (items.id in (select d.merged_into_id from items d where d.workspace_id = ${workspaceId} and d.merged_into_id is not null)
          or items.id in (select io.item_id from item_opportunities io))`),
    rows<{ id: string; names: string[] }>(needs.tags, sql`
      select it.item_id id, array_agg(t.name order by t.name) names from item_tags it join tags t on t.id = it.tag_id
      where t.workspace_id = ${workspaceId} group by it.item_id`),
    rows<{ id: string; ids: string[] }>(needs.cohorts, sql`
      select m.account_user_id id, array_agg(m.cohort_id::text) ids from cohort_members m join cohorts c on c.id = m.cohort_id
      where c.workspace_id = ${workspaceId} and c.selected group by m.account_user_id`),
    rows<{ id: string; line: string | null }>(needs.lines, sql`
      select x.id, crumb_area_line(x.id) line from (select distinct product_area_id id from items where workspace_id = ${workspaceId} and product_area_id is not null) x`),
  ]);

  const acct = new Map(accts.map(a => [a.id, { ...a, arr: Number(a.arr), fields: a.fields ?? {} }]));
  const hours = new Map(teams.map(t => [t.id, t.hours]));
  const group = new Map(groups.map(g => [g.id, { ...g, pipeline: readPipeline(g.pipeline) }]));
  const tagsOf = new Map(tagRows.map(t => [t.id, t.names]));
  const cohortsOf = new Map(cohortRows.map(c => [c.id, c.ids]));
  const lineOf = new Map(lines.map(l => [l.id, l.line]));
  return base.map(b => {
    const a = acct.get(b.account_id)!;
    const g = group.get(b.id);
    return {
      id: b.id,
      shortId: b.short_id,
      title: "",
      searchText: "",
      type: b.type,
      status: b.status,
      tags: tagsOf.get(b.id) ?? [],
      assigneeId: b.assignee_id,
      queueId: b.queue_id,
      lane: b.lane,
      lineId: (b.area_id && lineOf.get(b.area_id)) ?? null,
      replyDueAtIso: iso(b.due_ms),
      targetHours: (b.queue_id ? hours.get(b.queue_id) : null) ?? usualHours,
      createdAtIso: iso(b.created_ms)!,
      accountId: b.account_id,
      accountName: a.name,
      mergedAccounts: g?.merged ?? undefined,
      accountArrCents: a.arr,
      accountFields: a.fields,
      itemFields: b.fields ?? {},
      cohorts: cohortsOf.get(b.submitter_id) ?? [],
      arrAtStakeCents: Number(g ? g.stake : a.stake ?? 0),
      reachAccounts: g ? g.reach : a.reach ?? 1,
      pipeline: g ? g.pipeline : a.renewal_ms === null ? EMPTY_PIPELINE : { ...EMPTY_PIPELINE, nextRenewalMs: a.renewal_ms },
      lastReplySide: b.side,
      lastExternalReplyAtIso: iso(b.last_ms),
      vendorReplied: b.answered,
      externalProvider: b.external_provider,
      externalStatus: b.external_status,
      externalSyncedAtIso: iso(b.synced_ms),
      lastNotifiedAtIso: iso(b.told_ms),
      initiativeId: b.initiative_id,
      aiSeverity: b.ai_severity,
      mergedIntoId: b.merged_into_id,
    };
  });
}

/** What every view of this inbox shares: the fields a filter offers, and how the workspace ranks. */
export async function loadSetup({ workspace, user }: Session): Promise<Setup & { accountFields: FieldDef[]; itemFields: FieldDef[] }> {
  const ws = workspace.id;
  const [people, customers, inits, lines, teams, cohorts, tagRows, accountFields, itemFields, pipelineOn, [has], perms] = await Promise.all([
    db.select({ id: workspaceUsers.id, name: workspaceUsers.name }).from(workspaceUsers).where(eq(workspaceUsers.workspaceId, ws)).orderBy(asc(workspaceUsers.name)),
    // Every account with feedback.
    db.select({ value: accounts.id, label: accounts.name }).from(accounts)
      .where(and(eq(accounts.workspaceId, ws), sql`exists (select 1 from items i where i.account_id = ${accounts.id})`)),
    db.select({ value: initiatives.id, label: initiatives.name }).from(initiatives)
      .where(and(eq(initiatives.workspaceId, ws), sql`${initiatives.status} <> 'parked'`)).orderBy(asc(initiatives.name)),
    db.select({ value: productLines.id, label: productLines.name }).from(productLines).where(eq(productLines.workspaceId, ws)).orderBy(asc(productLines.position), asc(productLines.name)),
    db.select({ value: queues.id, label: queues.name }).from(queues).where(eq(queues.workspaceId, ws)).orderBy(asc(queues.name)),
    filterCohorts(ws),
    db.select({ name: tags.name }).from(tags).where(and(eq(tags.workspaceId, ws), sql`exists (select 1 from item_tags it where it.tag_id = ${tags.id})`)),
    listFields(ws, "account"),
    listFields(ws, "item"),
    workspaceHasPipeline(ws),
    db.select({
      lanes: sql<boolean>`exists (select 1 from items i where i.workspace_id = ${ws} and i.lane is not null)`,
      severity: sql<boolean>`exists (select 1 from items i where i.workspace_id = ${ws} and i.ai_severity is not null)`,
    }).from(sql`(select 1) one`),
    getPerms(),
  ]);
  const byName = (a: string, b: string) => a.localeCompare(b);
  // A role without "See ARR" gets ranked stand-ins (lib/arr-mask).
  const arrHidden = !can(perms, "arr.view");
  const scoring = clientScoring(workspace.scoring, scoreFields(itemFields, accountFields), arrHidden);
  return {
    fields: inboxFields({
      people: people.filter(p => p.id !== user.id).map(p => ({ value: p.id, label: p.name })),
      customers: customers.sort((a, b) => byName(a.label, b.label)),
      initiatives: inits,
      lines,
      queues: teams,
      cohorts: cohorts.map(c => ({ value: c.id, label: c.name })),
      tags: [...new Set(tagRows.map(t => t.name))].sort(byName),
      fields: [...accountFields.filter(filterable), ...itemFields.filter(filterable)],
      lanes: has!.lanes,
      pipeline: pipelineOn,
      severity: has!.severity,
    }),
    columns: inboxColumns({ scoring, arrHidden, pipeline: pipelineOn, severity: has!.severity, tags: tagRows.length > 0, teams, lines, accountFields, itemFields }),
    scoring, arrHidden, pipelineOn, meId: user.id, people, accountFields, itemFields,
  };
}

const usual = (s: Session) => s.workspace.firstReplyTargetHours ?? 24;

/** The whole view `key` asks for, over light rows. */
async function viewRows(session: Session, setup: Setup, key: string) {
  const ws = session.workspace.id;
  const ask = readAsk(key);
  const phrases = [...new Set(condsOf(active(ask.filters.q, setup.fields, setup.arrHidden).q).filter(c => c.f === "words").map(c => (c.v as string).trim().toLowerCase()))];
  const [light, found, ...said] = await Promise.all([
    lightRows(ws, usual(session), needsOf(ask, setup)),
    ask.query ? foundIds(ws, ask.query) : null,
    ...phrases.map(p => mentionIds(ws, p)),
  ]);
  const rows = setup.arrHidden ? maskArrDeep(light) : light;
  // The phrases a request says stand in for its text, so the filter reads it like any other.
  const saidBy = (id: string) => phrases.filter((_, i) => said[i]!.has(id)).join("\n");
  if (phrases.length) for (const r of rows) r.searchText = saidBy(r.id);
  return { ...viewOf(rows, setup, ask, Date.now(), r => !found || found.has(r.id)), phrases, saidBy };
}

/** The rows to show for `key` (askKey): everything while the workspace is small, else the first `take` of the view. */
export async function loadPage(session: Session, setup: Setup, key: string, take: number): Promise<InboxPage> {
  const ws = session.workspace.id;
  const mask = <T>(v: T) => (setup.arrHidden ? maskArrDeep(v) : v);
  const [n] = await db.select({ n: count() }).from(items).where(eq(items.workspaceId, ws));
  if (n!.n <= SEND_ALL) return { all: true, rows: mask(await loadItems(ws, usual(session))) };
  const size = Math.min(MAX_TAKE, Math.max(PAGE, take || 0));
  const view = await viewRows(session, setup, key);
  const ids = view.rows.slice(0, size).map(r => r.id);
  const full = new Map((await loadItems(ws, usual(session), ids)).map(r => [r.id, r]));
  // A request deleted between the two reads is gone from both.
  const rows = ids.flatMap(id => full.get(id) ?? []).map(r => ({ ...r, searchText: view.saidBy(r.id) }));
  return { all: false, rows: mask(rows), stats: view.stats, key, take: Math.max(size, take || 0) };
}

/** `limit` rows of the view from `offset`, how many it has, and its counts. ARR is real here: hide it when `setup.arrHidden`. */
export async function loadView(session: Session, setup: Setup, key: string, offset: number, limit: number) {
  const view = await viewRows(session, setup, key);
  const ids = view.rows.slice(offset, offset + limit).map(r => r.id);
  const full = new Map((await loadItems(session.workspace.id, usual(session), ids)).map(r => [r.id, r]));
  return { rows: ids.flatMap(id => full.get(id) ?? []), total: view.rows.length, stats: view.stats };
}

/** Every request of the view, for "Select all": what a bulk action says, asks and undoes with. */
export async function loadPicked(session: Session, setup: Setup, key: string): Promise<PickedRow[]> {
  const [view, rows] = await Promise.all([
    viewRows(session, setup, key),
    db.select({
      id: items.id, shortId: items.shortId, title: items.title, status: items.status, assigneeId: items.assigneeId, initiativeId: items.initiativeId,
      mergedIntoId: items.mergedIntoId, source: items.source,
      mergedCount: sql<number>`(select count(*)::int from items dups where dups.merged_into_id = items.id)`,
    }).from(items).where(eq(items.workspaceId, session.workspace.id)),
  ]);
  const by = new Map(rows.map(r => [r.id, r]));
  return view.rows.flatMap(r => by.get(r.id) ?? []);
}
