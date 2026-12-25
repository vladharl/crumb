import { loadPhiPanel } from "@/lib/privacy/phi-panel";
import { tellList } from "@/lib/items/mutations";
import { loadEvidence } from "@/lib/signals/evidence";
import { notFound } from "next/navigation";
import { sentLater } from "@/lib/sent-later";
import { db, conversations, conversationMessages, items, itemLogs, itemRecords, accounts, accountUsers, workspaceUsers, replies, statusEvents, attachments, initiatives, initiativeSuggestions, dedupeSuggestions, replaySummaries, customerNotifications, productAreas, queues, type ItemContext, type TrackerConfig, type FixConfig } from "@crumb/db";
import { and, asc, desc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getActiveSession } from "@/lib/server";
import { decisionLogOn } from "@/lib/workflow";
import { getPerms } from "@/lib/permissions-server";
import { can, may } from "@/lib/permissions";
import { maskArrDeep } from "@/lib/arr-mask";
import { loadThreadPipeline } from "@/lib/pipeline-db";
import { renewalLabel, withinDays } from "@/lib/pipeline";
import { accountRiskSignals } from "@/lib/insights/churn";
import { riskReasons, riskWord } from "@/lib/insights/risk-words";
import { voteSummary } from "@/lib/portal/server";
import { loadItemScore } from "@/lib/scoring-db";
import type { ScoringConfig, WorkflowConfig } from "@crumb/db";
import { ticketSuggestionConfigured } from "@/lib/ai/ticket";
import { isDemo } from "@/lib/demo";
import { embeddingsConfigured } from "@/lib/ai/embeddings";
import { replyConfigured } from "@/lib/ai/reply";
import { replaySummaryConfigured } from "@/lib/ai/replay-summary";
import { getReplayForItem } from "@/lib/replay/read";
import { parseUserAgent } from "@/lib/replay/ua";
import { hasFeature, integrationsAllowed, usageAnalyticsAllowed } from "@/lib/entitlements";
import { eventsBefore } from "@/lib/usage/signals";
import { answerDueMs } from "@/lib/reply-due";
import { LOOP_CLOSED_STATUSES } from "@/lib/loop";
import { emailConfigured } from "@/lib/email";
import { customerNotifyPlan } from "@/lib/notify/customer-plan";
import { mergedReach } from "@/lib/items/mutations";
import { UpgradeNotice } from "@/components/UpgradeNotice";
import { listTickets } from "@/lib/item-tickets";
import { rowDone } from "@/lib/item-tickets-rollup";
import { listFields } from "@/lib/custom-fields-db";
import { pruneValues } from "@/lib/custom-fields";
import type { CustomValues } from "@crumb/db";
import { ThreadView, type ThreadData } from "./ThreadView";
import type { TicketView } from "./ExternalTicketTile";
import type { FixView } from "./FixPanel";
import { fixAvailable, latestFix } from "@/lib/fix/run";
import { readFixAuto } from "@/lib/fix/auto";
import { readLane } from "@/lib/flow/decide";
import { decisionFor } from "@/lib/flow/run";
import type { TicketProvider } from "@/lib/ticket-providers";
import { trackersConnected } from "@/lib/tracker-sync";

// Combined ARR + follower count over a merge group {canonical} ∪ {its
// duplicates}. Summed over DISTINCT accounts so two duplicates from the same
// account don't double-count ARR. Computed at read time so it stays correct as
// ARR changes (feature 4).
async function loadMergeGroup(itemId: string): Promise<{ combinedArrCents: number; accountCount: number; followerCount: number; locations: number; parents: number; billing: number }> {
  // accountCount = the customers in the group (the inbox's "reach"),
  // computed off the same distinct-account set as the ARR sum so the two always
  // agree. That's the revenue-priority unit; followerCount (people) is kept for
  // the legacy display but is secondary.
  const [arrRows, followerRows] = await Promise.all([
    // Rolled up through the hierarchy: a location, its account and its parent
    // group count once (crumb_item_impact, migration 0060).
    db.execute(sql`
      SELECT x.arr, x.locations, x.parents, x.accounts AS billing,
        crumb_accounts_count(ARRAY(SELECT i.account_id FROM items i WHERE i.id = ${itemId} OR i.merged_into_id = ${itemId})) AS accts
      FROM crumb_item_impact(${itemId}) x
    `) as unknown as Promise<Array<{ arr: string | number; accts: string | number; locations: number; parents: number; billing: number }>>,
    db.execute(sql`
      SELECT COUNT(DISTINCT i.submitter_id)::int AS followers FROM items i
      WHERE i.id = ${itemId} OR i.merged_into_id = ${itemId}
    `) as unknown as Promise<Array<{ followers: string | number }>>,
  ]);
  return {
    combinedArrCents: Number(arrRows[0]?.arr ?? 0),
    accountCount: Number(arrRows[0]?.accts ?? 0),
    locations: Number(arrRows[0]?.locations ?? 0),
    parents: Number(arrRows[0]?.parents ?? 0),
    billing: Number(arrRows[0]?.billing ?? 0),
    followerCount: Number(followerRows[0]?.followers ?? 0),
  };
}

// The Details card's "Submitted from": a link to the page the customer was on,
// one device line, e.g. "Chrome 129 · macOS 14.5 · 1440×900 · en-GB · App 4.2.1",
// and the host that sent them there.
function contextView(c: ItemContext | null, createdAt: Date | string = new Date()): ThreadData["item"]["context"] {
  if (!c) return null;
  let page: { url: string; label: string } | null = null;
  let referrerHost: string | null = null;
  try {
    // http(s) and redacted at write; re-checked here because it renders as a link.
    if (c.page_url && /^https?:\/\//i.test(c.page_url)) {
      const u = new URL(c.page_url);
      page = { url: c.page_url, label: `${u.host}${u.pathname}` };
    }
  } catch { /* unparseable: no link */ }
  try { referrerHost = c.referrer ? new URL(c.referrer).host || null : null; } catch { /* unparseable: none */ }
  const ua = parseUserAgent(c.user_agent);
  const device = [
    ua.browserName && (ua.browserVersion ? `${ua.browserName} ${ua.browserVersion.split(".")[0]}` : ua.browserName),
    // The mobile SDKs send the model and OS themselves; their user agent is the SDK's.
    // The widget sends the OS when the browser gives its real version (Chrome, Edge).
    c.device,
    c.os ?? (ua.osName && (ua.osVersion ? `${ua.osName} ${ua.osVersion}` : ua.osName)),
    c.viewport && `${c.viewport.w}×${c.viewport.h}`,
    c.locale,
    c.app_version && `App ${c.app_version}`,
  ].filter(Boolean).join(" · ");
  const later = sentLater(c.written_at, createdAt);
  if (!page && !c.page_title && !device && !referrerHost && !c.errors?.length && !later) return null;
  return {
    pageUrl: page?.url ?? null,
    pageLabel: page?.label ?? null,
    pageTitle: c.page_title ?? null,
    device: device || null,
    userAgent: c.user_agent ?? null,
    referrerHost,
    sentLater: later,
    // The mobile SDKs send no user agent; the widget in an app's web view does.
    app: !c.os || c.user_agent ? null : c.platform === "ios" ? "the iOS app" : c.platform === "android" ? "the Android app" : null,
    errors: c.errors ?? [],
  };
}

type WorkspaceForThread = {
  emailOtherSources: boolean;
  id: string;
  slug: string;
  trialEndsAt: Date | null;
  scoring: ScoringConfig | null;
  workflow: WorkflowConfig | null;
  linearInstalledAt: Date | null;
  jiraInstalledAt: Date | null;
  githubInstalledAt: Date | null;
  githubAppInstallId: string | null;
  firstReplyTargetHours: number | null;
  fix: FixConfig | null;
  githubDefaultRepo: string | null;
  trackers: TrackerConfig | null;
  // Billing columns drive the AI entitlement check below. The full session
  // workspace row carries these; the type just narrows what loadThread uses.
  planId: string;
  subscriptionStatus: string | null;
};

// Usage breadcrumb: the submitter's tracked events leading up to submission.
// Gated like the other usage surfaces; returns null (card hidden) when off or
// empty. Best-effort — a failure must not block the thread from loading, so it
// can sit safely inside the parallel fan-out below.
async function loadUsageBreadcrumb(
  workspace: WorkspaceForThread,
  accountUserId: string,
  before: Date,
): Promise<Array<{ name: string; at: string; pageUrl: string | null }> | null> {
  if (!usageAnalyticsAllowed(workspace)) return null;
  try {
    const evs = await eventsBefore({ accountUserId, before, limit: 12 });
    return evs.length ? evs.map((e) => ({ name: e.name, at: e.ts.toISOString(), pageUrl: e.pageUrl })) : null;
  } catch {
    return null;
  }
}

async function loadThread(workspace: WorkspaceForThread, shortId: string, canManageInitiatives: boolean): Promise<ThreadData | null> {
  const workspaceId = workspace.id;
  const [head] = await db
    .select({
      id: items.id,
      shortId: items.shortId,
      title: items.title,
      body: items.body,
      type: items.type,
      status: items.status,
      createdAt: items.createdAt,
      accountId: items.accountId,
      accountName: accounts.name,
      accountArr: accounts.arrCents,
      accountRenewal: accounts.renewalDate,
      submitterId: items.submitterId,
      submitterName: accountUsers.name,
      submitterInitials: accountUsers.initials,
      // Where it came in, and what customerNotifyPlan needs to say whether
      // the submitter is emailed.
      source: items.source,
      sourceUrl: items.sourceUrl,
      context: items.context,
      submitterEmail: accountUsers.email,
      submitterUnsub: accountUsers.unsubscribedAll,
      submitterNotifyReplies: accountUsers.notifyReplies,
      submitterNotifyStatus: accountUsers.notifyStatus,
      assigneeId: items.assigneeId,
      queueId: items.queueId,
      lane: items.lane,
      replyDueAt: items.replyDueAt,
      teamHours: sql<number | null>`(SELECT q.reply_target_hours FROM queues q WHERE q.id = ${items.queueId})`,
      promiseDueAt: items.promiseDueAt,
      promiseOnShip: items.promiseOnShip,
      assigneeInitials: workspaceUsers.initials,
      assigneeName: workspaceUsers.name,
      externalProvider: items.externalProvider,
      externalTicketId: items.externalTicketId,
      externalTicketUrl: items.externalTicketUrl,
      externalStatus: items.externalStatus,
      externalSyncedAt: items.externalSyncedAt,
      initiativeId: items.initiativeId,
      initiativeName: initiatives.name,
      initiativeColor: initiatives.color,
      productAreaId: items.productAreaId,
      productAreaSource: items.productAreaSource,
      customValues: items.customValues,
      mergedIntoId: items.mergedIntoId,
      detectedLang: items.detectedLang,
      titleTranslated: items.titleTranslated,
      bodyTranslated: items.bodyTranslated,
      portalState: items.portalState,
      portalLocked: items.portalLocked,
      portalFlags: items.portalFlags,
    })
    .from(items)
    .innerJoin(accounts, eq(accounts.id, items.accountId))
    .innerJoin(accountUsers, eq(accountUsers.id, items.submitterId))
    .leftJoin(workspaceUsers, eq(workspaceUsers.id, items.assigneeId))
    .leftJoin(initiatives, eq(initiatives.id, items.initiativeId))
    .where(and(eq(items.workspaceId, workspaceId), eq(items.shortId, shortId)))
    .limit(1);

  if (!head) return null;

  // ── merge group (feature 4) ──
  const sugItem = alias(items, "dup_candidate");
  const mergedIntoItem = alias(items, "merged_into");

  // Past the head lookup, every read below depends only on `head` and is
  // otherwise independent, so issue them concurrently. This used to be a chain
  // of ~15 sequential awaits — one DB round trip stacked after another — which
  // is most of why a thread was slow to open. Reply-scoped reads (attachments +
  // the customers those replies cite) and the replay summary chain off their
  // inputs further down.
  const [
    ticketRows,
    mergedIntoRow,
    mergedCount,
    mergeGroup,
    pipeline,
    score,
    dupSuggestion,
    wsAuthor,
    rows,
    eventRows,
    noticeRows,
    initiativeOptions,
    suggestionRow,
    replayManifest,
    usageBreadcrumb,
    reach,
    areaNodes,
    itemFields,
    portalVotes,
    linkedRecords,
    evidence,
    tellData,
    accountRisk,
    pageLogs,
  ] = await Promise.all([
    listTickets(head.id),
    head.mergedIntoId
      ? db
          .select({ shortId: mergedIntoItem.shortId, title: mergedIntoItem.title })
          .from(mergedIntoItem)
          .where(eq(mergedIntoItem.id, head.mergedIntoId))
          .limit(1)
          .then((r) => r[0] ?? null)
      : Promise.resolve(null),
    db
      .select({ count: sql<number>`COUNT(*)::int` })
      .from(items)
      .where(eq(items.mergedIntoId, head.id))
      .then((r) => r[0]?.count ?? 0),
    loadMergeGroup(head.id),
    loadThreadPipeline(workspace.id, head.id),
    // ARR is always read here; the tile drops a dollar formula for a role without it.
    loadItemScore(workspace, head.id, false),
    db
      .select({
        candidateShortId: sugItem.shortId,
        candidateTitle: sugItem.title,
        similarity: dedupeSuggestions.similarity,
      })
      .from(dedupeSuggestions)
      .innerJoin(sugItem, eq(sugItem.id, dedupeSuggestions.candidateItemId))
      .where(and(eq(dedupeSuggestions.itemId, head.id), eq(dedupeSuggestions.status, "pending")))
      .orderBy(desc(dedupeSuggestions.createdAt))
      .limit(1)
      .then((r) => r[0] ?? null),
    db
      .select({ id: workspaceUsers.id, name: workspaceUsers.name, initials: workspaceUsers.initials })
      .from(workspaceUsers)
      .where(eq(workspaceUsers.workspaceId, workspaceId)),
    db
      .select()
      .from(replies)
      .where(eq(replies.itemId, head.id))
      .orderBy(asc(replies.createdAt)),
    db
      .select({
        id: statusEvents.id,
        fromStatus: statusEvents.fromStatus,
        toStatus: statusEvents.toStatus,
        reason: statusEvents.reason,
        at: statusEvents.at,
        byWorkspaceUserId: statusEvents.byWorkspaceUserId,
        ownerWorkspaceUserId: statusEvents.ownerWorkspaceUserId,
      })
      .from(statusEvents)
      .where(eq(statusEvents.itemId, head.id))
      .orderBy(asc(statusEvents.at)),
    db
      .select({
        id: customerNotifications.id,
        kind: customerNotifications.kind,
        toStatus: customerNotifications.toStatus,
        sentAt: customerNotifications.sentAt,
      })
      .from(customerNotifications)
      .where(eq(customerNotifications.itemId, head.id))
      .orderBy(asc(customerNotifications.sentAt)),
    db
      .select({ id: initiatives.id, name: initiatives.name, color: initiatives.color })
      .from(initiatives)
      .where(and(eq(initiatives.workspaceId, workspaceId), ne(initiatives.status, "parked")))
      .orderBy(asc(initiatives.name)),
    db
      .select({
        id: initiativeSuggestions.id,
        initiativeId: initiativeSuggestions.initiativeId,
        confidence: initiativeSuggestions.confidence,
        reason: initiativeSuggestions.reason,
        initiativeName: initiatives.name,
        initiativeColor: initiatives.color,
      })
      .from(initiativeSuggestions)
      .innerJoin(initiatives, eq(initiatives.id, initiativeSuggestions.initiativeId))
      .where(and(
        eq(initiativeSuggestions.itemId, head.id),
        eq(initiativeSuggestions.status, "pending"),
      ))
      .orderBy(desc(initiativeSuggestions.createdAt))
      .limit(1)
      .then((r) => r[0] ?? null),
    getReplayForItem(head.shortId, workspaceId),
    loadUsageBreadcrumb(workspace, head.submitterId, head.createdAt),
    mergedReach(workspaceId, head.id),
    db.select({ id: productAreas.id, parentId: productAreas.parentId, name: productAreas.name })
      .from(productAreas).where(eq(productAreas.workspaceId, workspaceId))
      .orderBy(asc(productAreas.position)),
    listFields(workspaceId, "item"),
    head.portalState ? voteSummary(head.id) : Promise.resolve(null),
    // Records in other systems tied to this request (a Salesforce Case, its RMAs).
    db.select({ object: itemRecords.object, label: itemRecords.label, url: itemRecords.url, recordId: itemRecords.recordId })
      .from(itemRecords).where(eq(itemRecords.itemId, head.id)).orderBy(sql`${itemRecords.object} <> 'Case'`, itemRecords.createdAt),
    loadEvidence(workspaceId, head.id),
    head.status === "shipped" || head.status === "declined" ? tellList(workspaceId, head.shortId) : Promise.resolve(null),
    hasFeature(workspace, "ai") ? accountRiskSignals(workspaceId, head.accountId).then(r => r[0] ?? null) : Promise.resolve(null),
    db.select({ lines: itemLogs.lines }).from(itemLogs).where(eq(itemLogs.itemId, head.id)).then(r => r[0]?.lines ?? null),
  ]);

  const { combinedArrCents, accountCount, followerCount } = mergeGroup;
  // Only where the customer has a hierarchy (locations or a parent group).
  const impact = mergeGroup.locations > 0 || mergeGroup.parents > 0
    ? { arrCents: combinedArrCents, locations: mergeGroup.locations, accounts: mergeGroup.billing, parents: mergeGroup.parents }
    : null;
  const wsAuthorById = Object.fromEntries(wsAuthor.map((u) => [u.id, u]));

  // Resolve only the customers these replies actually cite — not every account
  // user in the workspace. The old query loaded the entire account_users table
  // for the workspace on every thread open, so load time grew with customer
  // count regardless of thread size. Attachments fetch alongside the lookup.
  const replyIds = rows.map((r) => r.id);
  const acctAuthorIds = [...new Set(rows.map((r) => r.accountUserId).filter((id): id is string => !!id))];
  const acctAuthorPromise = acctAuthorIds.length === 0
    ? Promise.resolve([] as Array<{ id: string; name: string; initials: string }>)
    : db
        .select({ id: accountUsers.id, name: accountUsers.name, initials: accountUsers.initials })
        .from(accountUsers)
        .where(inArray(accountUsers.id, acctAuthorIds));
  const attachmentRows = replyIds.length === 0 ? [] : await db
    .select({
      id: attachments.id,
      replyId: attachments.replyId,
      filename: attachments.filename,
      contentType: attachments.contentType,
      sizeBytes: attachments.sizeBytes,
    })
    .from(attachments)
    .where(and(inArray(attachments.replyId, replyIds), isNotNull(attachments.replyId)));
  const acctAuthor = await acctAuthorPromise;
  const acctAuthorById = Object.fromEntries(acctAuthor.map((u) => [u.id, u]));
  const attachmentsByReply = new Map<string, typeof attachmentRows>();
  for (const a of attachmentRows) {
    if (!a.replyId) continue;
    const arr = attachmentsByReply.get(a.replyId) ?? [];
    arr.push(a);
    attachmentsByReply.set(a.replyId, arr);
  }

  const messages = rows.map(r => {
    const atts = (attachmentsByReply.get(r.id) ?? []).map(a => ({
      id: a.id,
      filename: a.filename,
      contentType: a.contentType,
      sizeBytes: a.sizeBytes,
    }));
    if (r.workspaceUserId && wsAuthorById[r.workspaceUserId]) {
      const u = wsAuthorById[r.workspaceUserId]!;
      return {
        id: r.id, kind: "vendor" as const, authorName: u.name, authorInitials: u.initials,
        body: r.body, internal: r.internal, createdAt: r.createdAt.toISOString(), attachments: atts,
      };
    }
    if (r.accountUserId && acctAuthorById[r.accountUserId]) {
      const u = acctAuthorById[r.accountUserId]!;
      return {
        id: r.id, kind: "customer" as const, authorName: u.name, authorInitials: u.initials,
        body: r.body, internal: r.internal, createdAt: r.createdAt.toISOString(), attachments: atts,
      };
    }
    return {
      id: r.id, kind: "system" as const, authorName: "—", authorInitials: "·",
      body: r.body, internal: r.internal, createdAt: r.createdAt.toISOString(), attachments: atts,
    };
  });

  const events = eventRows.map(e => ({
    id: e.id,
    fromStatus: e.fromStatus,
    toStatus: e.toStatus,
    reason: e.reason,
    byName: e.byWorkspaceUserId ? (wsAuthorById[e.byWorkspaceUserId]?.name ?? null) : null,
    ownerName: e.ownerWorkspaceUserId ? (wsAuthorById[e.ownerWorkspaceUserId]?.name ?? null) : null,
    at: e.at.toISOString(),
  }));

  // Loop ledger entries — every time the customer was actually notified.
  // Rendered as crumbs in the Trail; a terminal-status notice is the loop
  // visibly closing ("Maya was told it shipped").
  const notices = noticeRows.map(n => ({
    id: n.id,
    kind: n.kind as "reply" | "status",
    toStatus: n.toStatus,
    at: n.sentAt.toISOString(),
  }));

  // An assistant line whose model-written words failed the check: what the
  // model wrote and why it was held back (lib/line/turn.ts).
  const replacedNote = (meta: unknown): string | null => {
    const m = meta as { check?: { ok?: boolean; problems?: string[] }; modelReply?: string } | null;
    if (!m?.check || m.check.ok !== false || !m.modelReply) return null;
    return `Held back: "${m.modelReply}" (${(m.check.problems ?? []).join("; ") || "failed the check"})`;
  };

  // Crumb Line chats that ended in this request: a log for the Trail tab, so
  // a teammate can read what the customer and the assistant said.
  const chatRows = await db
    .select({ id: conversations.id, channel: conversations.channel, status: conversations.status, handoffReason: conversations.handoffReason, safety: conversations.safety, createdAt: conversations.createdAt })
    .from(conversations)
    .where(eq(conversations.itemId, head.id))
    .orderBy(asc(conversations.createdAt))
    .limit(5);
  const chatLines = chatRows.length
    ? await db
        .select({ conversationId: conversationMessages.conversationId, role: conversationMessages.role, body: conversationMessages.body, meta: conversationMessages.meta, at: conversationMessages.createdAt })
        .from(conversationMessages)
        .where(inArray(conversationMessages.conversationId, chatRows.map(c => c.id)))
        .orderBy(asc(conversationMessages.createdAt))
    : [];
  const chats = chatRows.map(c => ({
    id: c.id,
    channel: c.channel,
    handedOff: c.status === "human",
    handoffReason: c.safety ? "safety" : c.handoffReason,
    at: c.createdAt.toISOString(),
    lines: chatLines.filter(l => l.conversationId === c.id).map(l => ({ role: l.role, body: l.body, at: l.at.toISOString(), replaced: replacedNote(l.meta) })),
  }));

  // Linked replay session (one item ↔ at most one session). The card
  // disappears if there's nothing recorded for this item — including the
  // common case where session record is disabled for the workspace.
  let replaySummaryRow: { summary: string; highlights: string[] | null } | null = null;
  if (replayManifest) {
    const [s] = await db
      .select({ summary: replaySummaries.summary, highlights: replaySummaries.highlights })
      .from(replaySummaries)
      .where(eq(replaySummaries.sessionId, replayManifest.id))
      .limit(1);
    replaySummaryRow = s ?? null;
  }
  const replay = replayManifest
    ? {
        id: replayManifest.id,
        startedAt: replayManifest.startedAt,
        endedAt: replayManifest.endedAt,
        pageUrl: replayManifest.pageUrl,
        userAgent: replayManifest.userAgent,
        viewportW: replayManifest.viewportW,
        viewportH: replayManifest.viewportH,
        screenW: replayManifest.screenW,
        screenH: replayManifest.screenH,
        deviceType: replayManifest.deviceType,
        browserName: replayManifest.browserName,
        browserVersion: replayManifest.browserVersion,
        osName: replayManifest.osName,
        osVersion: replayManifest.osVersion,
        callerIp: replayManifest.callerIp,
        geoCountry: replayManifest.geoCountry,
        geoCity: replayManifest.geoCity,
        eventCount: replayManifest.eventCount,
        sizeBytes: replayManifest.sizeBytes,
        durationMs: replayManifest.durationMs,
        chunks: replayManifest.chunks,
        summary: replaySummaryRow?.summary ?? null,
        highlights: replaySummaryRow?.highlights ?? null,
        aiSummaryAvailable: replaySummaryConfigured() && hasFeature(workspace, "ai"),
      }
    : null;

  const fixOn = fixAvailable(workspace);
  const lane = readLane(head.lane);
  // When the answer is due, by the inbox's own rule.
  const said = messages.filter(m => !m.internal && m.kind !== "system");
  const lastSaid = said.at(-1);
  const dueAt = LOOP_CLOSED_STATUSES.has(head.status) || head.mergedIntoId || lastSaid?.kind === "vendor" ? null : answerDueMs({
    sinceMs: new Date(lastSaid?.createdAt ?? head.createdAt).getTime(),
    targetHours: head.teamHours ?? workspace.firstReplyTargetHours ?? 24,
    firstDueMs: head.replyDueAt?.getTime() ?? null,
    answeredBefore: said.some(m => m.kind === "vendor"),
  });
  const [fixRun, decision] = await Promise.all([fixOn || lane ? latestFix(head.id) : null, lane ? decisionFor(head.id) : null]);

  return {
    item: {
      shortId: head.shortId,
      title: head.title,
      body: head.body,
      type: head.type,
      status: head.status,
      externalProvider:  head.externalProvider as TicketProvider | null,
      externalTicketId:  head.externalTicketId,
      externalTicketUrl: head.externalTicketUrl,
      externalStatus:    head.externalStatus,
      externalSyncedAt:  head.externalSyncedAt ? head.externalSyncedAt.toISOString() : null,
      tickets: ticketRows.map(t => ({
        id: t.id,
        provider: t.provider as TicketView["provider"],
        key: t.ticketKey,
        url: t.url,
        status: t.status,
        done: rowDone(t),
        project: t.project,
        release: t.release,
        syncedAt: t.syncedAt ? t.syncedAt.toISOString() : null,
      })),
      createdAt: head.createdAt.toISOString(),
      detectedLang: head.detectedLang,
      titleTranslated: head.titleTranslated,
      bodyTranslated: head.bodyTranslated,
      source: head.source,
      // A deep link back to the call/ticket, from connector data: only an
      // http(s) URL is ever rendered as a link.
      sourceUrl: head.sourceUrl && /^https?:\/\//i.test(head.sourceUrl) ? head.sourceUrl : null,
      context: contextView(head.context, head.createdAt),
    },
    // Whether a reply / status change will actually email the submitter: the
    // same plan the send paths gate on, so the composer's copy can't drift.
    notifyPlan: customerNotifyPlan({
      source: head.source,
      submitterEmail: head.submitterEmail,
      unsubscribedAll: head.submitterUnsub,
      notifyReplies: head.submitterNotifyReplies,
      notifyStatus: head.submitterNotifyStatus,
      emailConfigured: emailConfigured(),
      emailOthers: workspace.emailOtherSources,
    }),
    mergedReach: reach,
    account: {
      id: head.accountId,
      name: head.accountName,
      arrCents: head.accountArr,
      renewal: withinDays(head.accountRenewal?.getTime() ?? null, 90, Date.now()) ? renewalLabel(head.accountRenewal!.getTime(), Date.now()) : null,
      risk: accountRisk && accountRisk.riskLevel !== "low"
        ? { word: riskWord(accountRisk.riskLevel), high: accountRisk.riskLevel === "high", why: riskReasons(accountRisk) } : null,
    },
    submitter: {
      name: head.submitterName,
      initials: head.submitterInitials,
    },
    assignee: head.assigneeId && head.assigneeInitials
      ? { id: head.assigneeId, initials: head.assigneeInitials, name: head.assigneeName ?? "" }
      : null,
    messages,
    events,
    notices,
    chats,
    teammates: wsAuthor, // for @-mention autocomplete + highlight (internal notes)
    promise: head.promiseOnShip ? "ship" : head.promiseDueAt?.toISOString().slice(0, 10) ?? null,
    decisionLog: decisionLogOn(workspace.workflow),
    impact,
    queue: {
      id: head.queueId,
      dueAt,
      options: await db.select({ value: queues.id, label: queues.name }).from(queues)
        .where(eq(queues.workspaceId, workspace.id)).orderBy(asc(queues.name)),
    },
    initiative: head.initiativeId
      ? { id: head.initiativeId, name: head.initiativeName ?? "", color: head.initiativeColor }
      : null,
    initiativeOptions,
    canManageInitiatives,
    area: {
      current: head.productAreaId,
      byAi: head.productAreaSource === "ai",
      // "Theme / Area / Sub-area" paths, each node followed by what sits under it, in map order.
      options: areaNodes.filter((n) => !n.parentId).flatMap((t) => [
        { id: t.id, label: t.name },
        ...areaNodes.filter((n) => n.parentId === t.id).flatMap((a) => [
          { id: a.id, label: `${t.name} / ${a.name}` },
          ...areaNodes.filter((n) => n.parentId === a.id).map((x) => ({ id: x.id, label: `${t.name} / ${a.name} / ${x.name}` })),
        ]),
      ]),
    },
    fields: { defs: itemFields, values: pruneValues(itemFields, head.customValues as CustomValues) },
    suggestion: suggestionRow
      ? {
          id: suggestionRow.id,
          initiativeId: suggestionRow.initiativeId,
          initiativeName: suggestionRow.initiativeName,
          initiativeColor: suggestionRow.initiativeColor,
          confidence: suggestionRow.confidence,
          reason: suggestionRow.reason,
        }
      : null,
    route: lane && {
      lane,
      dial: readFixAuto(workspace.fix, workspace.githubDefaultRepo).dial,
      decision: decision && {
        rule: decision.ruleName, type: decision.type, stopped: decision.stopped, checks: decision.checks, at: decision.createdAt.toISOString(),
        movedBy: decision.correctedLane ? decision.movedBy ?? "a teammate" : null, first: readLane(decision.lane) ?? "person",
      },
      verdict: fixRun?.verdict ? { merged: fixRun.verdict === "merged", by: fixRun.decidedBy, at: (fixRun.decidedAt ?? fixRun.updatedAt).toISOString(), noReview: fixRun.ship } : null,
      told: noticeRows.at(-1)?.sentAt.toISOString() ?? null,
    },
    fix: fixOn
      ? {
          latest: fixRun && {
            status: fixRun.status as FixView["status"], why: fixRun.why, detail: fixRun.detail, summary: fixRun.summary, diff: fixRun.diff,
            testDiff: fixRun.testDiff, changedLines: fixRun.changedLines, issueUrl: fixRun.issueUrl, prUrl: fixRun.prUrl,
          },
          // The workflow's pull request closes the issue when it merges.
          turnedDown: fixRun?.verdict === "rejected",
          merged: fixRun?.verdict === "merged" || !fixRun?.verdict && !!fixRun?.prUrl && ticketRows.some(t => t.ticketKey === fixRun.issueKey && rowDone(t)),
        }
      : null,
    workspaceIntegrations: {
      linearInstalledAt: workspace.linearInstalledAt ? workspace.linearInstalledAt.toISOString() : null,
      jiraInstalledAt:   workspace.jiraInstalledAt   ? workspace.jiraInstalledAt.toISOString()   : null,
      githubInstalledAt: workspace.githubInstalledAt ? workspace.githubInstalledAt.toISOString() : null,
      // A downgrade keeps trackers connected; the tile then says the plan is
      // why it can't create tickets.
      integrationsAllowed: integrationsAllowed(workspace),
      trackers: trackersConnected(workspace.trackers),
    },
    aiTicketAvailable: ticketSuggestionConfigured() && hasFeature(workspace, "ai"),
    aiReplyAvailable: replyConfigured() && hasFeature(workspace, "ai"),
    replay,
    usageBreadcrumb,
    pageLogs,
    merge: {
      mergedInto: head.mergedIntoId && mergedIntoRow ? { shortId: mergedIntoRow.shortId, title: mergedIntoRow.title } : null,
      mergedCount,
      combinedArrCents,
      accountCount,
      followerCount,
      pendingSuggestion: dupSuggestion
        ? {
            candidateShortId: dupSuggestion.candidateShortId,
            candidateTitle: dupSuggestion.candidateTitle,
            similarity: dupSuggestion.similarity,
          }
        : null,
      // "Find similar" is only meaningful where embeddings exist (Cloud + AI).
      dedupAvailable: embeddingsConfigured() && hasFeature(workspace, "ai"),
    },
    pipeline: pipeline ? { ...pipeline, nowMs: Date.now() } : null,
    linkedRecords,
    evidence,
    tell: tellData,
    score,
    portal: head.portalState && portalVotes
      ? {
          itemId: head.id,
          state: head.portalState as "public" | "pending" | "rejected",
          locked: head.portalLocked,
          flags: head.portalFlags ?? [],
          votes: portalVotes.votes,
          voterAccounts: portalVotes.accounts,
          url: `/${workspace.slug}/ideas/${head.shortId}`,
        }
      : null,
  };
}

export async function ThreadViewTile({ shortId }: { shortId: string }) {
  // Opt-in server timing for diagnosing "thread is slow to open" on a real
  // deployment (dev slowness is just on-demand route compilation). Set
  // CRUMB_PERF_LOG=1 and tail the server log: a high `load` ms points at DB
  // latency / pool contention, a low one means the cost is elsewhere (RSC
  // stream, CPU). Zero overhead when the env var is unset.
  const perf = process.env.CRUMB_PERF_LOG ? performance.now() : 0;
  const { workspace, user } = await getActiveSession();
  const sessionAt = perf ? performance.now() : 0;
  const canManageInitiatives = may(user, "requests.edit");
  const [loaded, perms, phi] = await Promise.all([loadThread(workspace, shortId, canManageInitiatives), getPerms(), loadPhiPanel(workspace, user, shortId)]);
  // A role without "See ARR" gets stand-ins (lib/arr-mask).
  const arrHidden = !can(perms, "arr.view");
  const seen = loaded && !can(perms, "recordings.view") ? { ...loaded, replay: null } : loaded;
  const data = seen && arrHidden
    ? maskArrDeep({ ...seen, score: seen.score?.usesRevenue ? null : seen.score })
    : seen;
  if (perf) {
    const now = performance.now();
    console.log(
      `[perf] thread ${shortId} session=${(sessionAt - perf).toFixed(0)}ms load=${(now - sessionAt).toFixed(0)}ms total=${(now - perf).toFixed(0)}ms`,
    );
  }
  if (!data) notFound();
  const canWrite = may(user, "requests.edit");
  const isAdmin = may(user, "settings.manage");
  // AI drafting set up (Cloud) but not in this plan: the drafts show locked
  // with the upgrade notice. Self-host has no plan to sell, so nothing shows.
  // Reply and ticket drafts each gate on their own setup.
  const aiOff = !hasFeature(workspace, "ai");
  const upgrade = <UpgradeNotice feature="ai" isAdmin={isAdmin} />;
  return (
    <ThreadView
      data={isDemo(workspace) ? { ...data, aiTicketAvailable: true, phi } : { ...data, phi }}
      demo={isDemo(workspace)}
      canWrite={canWrite}
      isAdmin={isAdmin}
      aiUpgrade={replyConfigured() && aiOff ? upgrade : null}
      ticketAiUpgrade={ticketSuggestionConfigured() && aiOff ? upgrade : null}
    />
  );
}
