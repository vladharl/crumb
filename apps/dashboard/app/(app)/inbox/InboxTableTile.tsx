import {
  db, accounts, workspaceUsers, initiatives,
} from "@crumb/db";
import { and, asc, eq, ne } from "drizzle-orm";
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
import { CaptureTriage } from "./CaptureTriage";
import { loadViews, mayShare, shareWith } from "@/lib/views/db";
import { readUrl } from "@/lib/views/url";
import { loadPage, loadSetup } from "./load";
import { PAGE, askKey } from "./view";
import { loadPendingCaptures } from "./captures";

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
        setup={{ fields: setup.fields, scoring: setup.scoring, columns: setup.columns, arrHidden: setup.arrHidden, pipelineOn: setup.pipelineOn, meId: setup.meId, people: setup.people }}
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
