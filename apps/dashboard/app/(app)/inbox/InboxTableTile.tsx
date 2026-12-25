import {
  db, accounts, workspaceUsers, initiatives, inboundCaptures, attachments,
} from "@crumb/db";
import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { may } from "@/lib/permissions";
import { getActiveSession } from "@/lib/server";
import { decisionLogOn } from "@/lib/workflow";
import { clusterConfigured } from "@/lib/ai/cluster";
import { emailConfigured } from "@/lib/email";
import { hasFeature, workspacePlan } from "@/lib/entitlements";
import { isCloud } from "@/lib/tier";
import { getAiUsage } from "@/lib/usage";
import { AiUsageNotice, UpgradeNotice } from "@/components/UpgradeNotice";
import { InboxTable, type Assignee, type InitiativeOption } from "./InboxTable";
import { CaptureTriage, type CaptureRow, type AccountOption } from "./CaptureTriage";
import { loadViews, mayShare, shareWith } from "@/lib/views/db";
import { readUrl } from "@/lib/views/url";
import { loadPage, loadSetup } from "./load";
import { PAGE, askKey } from "./view";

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

async function loadAssignees(workspaceId: string): Promise<Assignee[]> {
  return db
    .select({ id: workspaceUsers.id, name: workspaceUsers.name, initials: workspaceUsers.initials })
    .from(workspaceUsers)
    .where(eq(workspaceUsers.workspaceId, workspaceId))
    .orderBy(asc(workspaceUsers.name));
}

export async function InboxTableTile({ search }: { search: URLSearchParams }) {
  const session = await getActiveSession();
  const { workspace, user: me } = session;
  const [setup, views] = await Promise.all([loadSetup(session), loadViews(session, "inbox")]);
  const url = readUrl(search, views);
  const [page, assignees, initiativeOptions, captureData, aiUsage, team] = await Promise.all([
    loadPage(session, setup, askKey(url.params, false, url.view !== null), PAGE),
    loadAssignees(workspace.id),
    loadInitiativeOptions(workspace.id),
    loadPendingCaptures(workspace.id),
    getAiUsage(workspace),
    shareWith(session),
  ]);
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
        page={page}
        setup={{ fields: setup.fields, scoring: setup.scoring, arrHidden: setup.arrHidden, pipelineOn: setup.pipelineOn, meId: setup.meId, people: setup.people }}
        unknownSenders={captureData.captures.length}
        unknownPanel={<CaptureTriage captures={captureData.captures} accounts={captureData.accountOptions} canWrite={canWrite} />}
        assignees={assignees}
        canWrite={canWrite}
        isAdmin={isAdmin}
        views={views}
        team={team}
        canShare={mayShare(session, "inbox")}
        aiEntitled={aiEntitled}
        initiatives={initiativeOptions}
        decisionLog={decisionLogOn(workspace.workflow)}
        canManageInitiatives={canManageInitiatives}
        clusterEnabled={aiEntitled && clusterConfigured() && initiativeOptions.length > 0}
        // Cloud Free: the cluster control shows locked and opens this. Self-host
        // has no plan to sell, so the control stays hidden there.
        aiUpgrade={!aiEntitled && isCloud() ? <UpgradeNotice feature="ai" isAdmin={isAdmin} /> : null}
        emailConfigured={emailConfigured()}
        emailOthers={workspace.emailOtherSources}
        nowMs={Date.now()}
      />
    </>
  );
}
