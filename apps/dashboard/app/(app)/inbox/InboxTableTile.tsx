import { itemReachSql } from "@/lib/asker-sql";
import { decisionLogOn } from "@/lib/workflow";
import { listFields } from "@/lib/custom-fields-db";
import { getPerms } from "@/lib/permissions-server";
import { can, may } from "@/lib/permissions";
import { maskArrDeep } from "@/lib/arr-mask";
import { filterable } from "@/lib/account-filters";
import {
  db, items, accounts, accountUsers, workspaceUsers, initiatives, initiativeSuggestions, inboundCaptures, attachments, inboxViews, queues, productLines,
} from "@crumb/db";
import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { statusLabel } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { lastTurnSideSql } from "@/lib/loop-sql";
import { pipelineJsonSql, readPipeline } from "@/lib/pipeline-sql";
import { workspaceHasPipeline } from "@/lib/pipeline-db";
import { clientScoring, scoreFields } from "@/lib/scoring-config";
import { itemSearchText } from "@/lib/search";
import { clusterConfigured } from "@/lib/ai/cluster";
import { emailConfigured } from "@/lib/email";
import { hasFeature, workspacePlan } from "@/lib/entitlements";
import { isCloud } from "@/lib/tier";
import { getAiUsage } from "@/lib/usage";
import { AiUsageNotice, UpgradeNotice } from "@/components/UpgradeNotice";
import { filterCohorts } from "@/lib/integrations/analytics/cohorts";
import { InboxTable, type InboxRow, type Assignee, type InitiativeOption } from "./InboxTable";
import { CaptureTriage, type CaptureRow, type AccountOption } from "./CaptureTriage";
import type { SavedView } from "./views-actions";

export async function loadItems(workspaceId: string, usualHours = 24): Promise<InboxRow[]> {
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
  // fuzzy-matched on the client, so it ships full bodies and replies.
  const searchText = itemSearchText.as("search_text");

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
  // nothing counts twice: crumb_item_impact, migration 0060.
  const arrAtStake = sql<string>`(SELECT arr FROM crumb_item_impact(items.id))`.as("arr_at_stake");

  // Reach: how many distinct accounts are asking (the merge group's account
  // count; a location counts as its billing account, as in Insights). Drives
  // the "N accounts" signal and the reach multiplier.
  const reachAccounts = sql<number>`${itemReachSql(sql`items`)}`.as("reach_accounts");

  const mergedAccounts = sql<Array<{ id: string; name: string }> | null>`(
    SELECT jsonb_agg(DISTINCT jsonb_build_object('id', ga.id, 'name', ga.name))
    FROM items g JOIN accounts ga ON ga.id = g.account_id WHERE g.merged_into_id = items.id
  )`.as("merged_accounts");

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
    .where(eq(items.workspaceId, workspaceId))
    .orderBy(desc(items.createdAt));

  return rows.map(r => ({
    id: r.id,
    shortId: r.shortId,
    title: r.title,
    preview: r.preview === null ? null : r.preview.length > 140 ? r.preview.slice(0, 140).trimEnd() + "…" : r.preview,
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

async function loadInitiativeOptions(workspaceId: string): Promise<InitiativeOption[]> {
  return db
    .select({
      id: initiatives.id,
      name: initiatives.name,
      color: initiatives.color,
      status: initiatives.status,
    })
    .from(initiatives)
    .where(and(eq(initiatives.workspaceId, workspaceId), ne(initiatives.status, "parked")))
    .orderBy(asc(initiatives.name));
}

// Pending captures (forwarded feedback awaiting account mapping) surfaced at the
// top of the Inbox. Lifted from the retired Captures page's tile query.
async function loadPendingCaptures(workspaceId: string): Promise<{ captures: CaptureRow[]; accountOptions: AccountOption[] }> {
  const sug = alias(accounts, "sug_acct");
  const rows = await db
    .select({
      id: inboundCaptures.id,
      source: inboundCaptures.source,
      fromEmail: inboundCaptures.fromEmail,
      fromName: inboundCaptures.fromName,
      subject: inboundCaptures.subject,
      body: inboundCaptures.body,
      suggestedAccountId: inboundCaptures.suggestedAccountId,
      suggestedAccountName: inboundCaptures.suggestedAccountName,
      suggestedConfidence: inboundCaptures.suggestedConfidence,
      createdAt: inboundCaptures.createdAt,
      sugName: sug.name,
    })
    .from(inboundCaptures)
    .leftJoin(sug, eq(sug.id, inboundCaptures.suggestedAccountId))
    .where(and(eq(inboundCaptures.workspaceId, workspaceId), eq(inboundCaptures.status, "pending")))
    .orderBy(desc(inboundCaptures.createdAt));

  const accountOptions: AccountOption[] = await db
    .select({ id: accounts.id, name: accounts.name })
    .from(accounts)
    .where(eq(accounts.workspaceId, workspaceId))
    .orderBy(asc(accounts.name));

  const files = rows.length === 0 ? [] : await db
    .select({ id: attachments.id, filename: attachments.filename, captureId: attachments.captureId })
    .from(attachments)
    .where(inArray(attachments.captureId, rows.map(r => r.id)))
    .orderBy(asc(attachments.createdAt));

  const captures: CaptureRow[] = rows.map(r => ({
    id: r.id,
    source: r.source,
    fromEmail: r.fromEmail,
    fromName: r.fromName,
    subject: r.subject,
    body: r.body,
    files: files.filter(f => f.captureId === r.id).map(f => ({ id: f.id, filename: f.filename })),
    suggestedAccountId: r.suggestedAccountId,
    suggestedAccountName: r.sugName ?? r.suggestedAccountName,
    suggestedConfidence: r.suggestedConfidence,
    createdAtIso: r.createdAt.toISOString(),
  }));

  return { captures, accountOptions };
}

// This member's saved views (personal, so scoped by membership, not workspace).
async function loadViews(workspaceUserId: string): Promise<SavedView[]> {
  return db
    .select({ id: inboxViews.id, name: inboxViews.name, query: inboxViews.query })
    .from(inboxViews)
    .where(eq(inboxViews.workspaceUserId, workspaceUserId))
    .orderBy(asc(inboxViews.name));
}

async function loadAssignees(workspaceId: string): Promise<Assignee[]> {
  return db
    .select({ id: workspaceUsers.id, name: workspaceUsers.name, initials: workspaceUsers.initials })
    .from(workspaceUsers)
    .where(eq(workspaceUsers.workspaceId, workspaceId))
    .orderBy(asc(workspaceUsers.name));
}

export async function InboxTableTile() {
  const { workspace, user: me } = await getActiveSession();
  const [rawRows, assignees, initiativeOptions, captureData, aiUsage, views, accountFieldDefs, itemFieldDefs, perms, pipelineOn, queueOptions, lineOptions, cohortOptions] = await Promise.all([
    loadItems(workspace.id, workspace.firstReplyTargetHours ?? 24),
    loadAssignees(workspace.id),
    loadInitiativeOptions(workspace.id),
    loadPendingCaptures(workspace.id),
    getAiUsage(workspace),
    loadViews(me.id),
    listFields(workspace.id, "account"),
    listFields(workspace.id, "item"),
    getPerms(),
    workspaceHasPipeline(workspace.id),
    db.select({ id: queues.id, name: queues.name }).from(queues).where(eq(queues.workspaceId, workspace.id)).orderBy(asc(queues.name)),
    db.select({ id: productLines.id, name: productLines.name }).from(productLines).where(eq(productLines.workspaceId, workspace.id)).orderBy(asc(productLines.position), asc(productLines.name)),
    filterCohorts(workspace.id),
  ]);
  // A role without "See ARR" gets ranked stand-ins (lib/arr-mask).
  const arrHidden = !can(perms, "arr.view");
  const rows = arrHidden ? maskArrDeep(rawRows) : rawRows;
  const isAdmin = may(me, "settings.manage");
  const canManageInitiatives = may(me, "requests.edit");
  // Viewers are read-only — gates the bulk status/assign bar. (Same expr as
  // canManageInitiatives today, but kept distinct for clarity of intent.)
  const canWrite = may(me, "requests.edit");
  // AI clustering is gated on the workspace's plan entitlement (cloud-only
  // by construction) — controls whether the "Cluster selected" UI shows.
  const aiEntitled = hasFeature(workspace, "ai");

  return (
    <>
      {/* Auto-triage, clustering and reply drafts share this month's AI budget;
          say so from 80% instead of letting them stop silently at the cap. */}
      {aiUsage && <AiUsageNotice percent={aiUsage.percent} resetsAt={aiUsage.resetsAt} isAdmin={isAdmin} plan={workspacePlan(workspace)} />}
      <InboxTable
        rows={rows}
        unknownSenders={captureData.captures.length}
        unknownPanel={<CaptureTriage captures={captureData.captures} accounts={captureData.accountOptions} canWrite={canWrite} />}
        assignees={assignees}
        meId={me.id}
        canWrite={canWrite}
        isAdmin={isAdmin}
        views={views}
        aiEntitled={aiEntitled}
        initiatives={initiativeOptions}
        arrHidden={arrHidden}
        pipelineOn={pipelineOn}
        decisionLog={decisionLogOn(workspace.workflow)}
        queues={queueOptions}
        lines={lineOptions}
        cohorts={cohortOptions}
        scoring={clientScoring(workspace.scoring, scoreFields(itemFieldDefs, accountFieldDefs), arrHidden)}
        filterFields={{ account: accountFieldDefs.filter(filterable), item: itemFieldDefs.filter(filterable) }}
        canManageInitiatives={canManageInitiatives}
        clusterEnabled={aiEntitled && clusterConfigured() && initiativeOptions.length > 0}
        // Cloud Free: the cluster control shows locked and opens this. Self-host
        // has no plan to sell, so the control stays hidden there.
        aiUpgrade={!aiEntitled && isCloud() ? <UpgradeNotice feature="ai" isAdmin={isAdmin} /> : null}
        emailConfigured={emailConfigured()}
        nowMs={Date.now()}
      />
    </>
  );
}
