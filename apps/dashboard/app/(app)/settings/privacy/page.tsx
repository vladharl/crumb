import { alias } from "drizzle-orm/pg-core";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db, retentionRules, deletionLog, workspaceUsers, phiIncidents, phiVault, items, attachments } from "@crumb/db";
import { isPhiReviewer, phiEntitled, phiOn } from "@/lib/privacy/phi-gate";
import { vaultReady } from "@/lib/privacy/vault";
import { listSpotChecks } from "@/lib/privacy/spot-check";
import { getActiveSession } from "@/lib/server";
import { backupWindowDays } from "@/lib/privacy/subject";
import { AiCard, PhiCard, PhiReviewCard, RedactionCard, RetentionCard, SubjectCard } from "./PrivacyCards";

const resolver = alias(workspaceUsers, "resolver");

export const dynamic = "force-dynamic";
export const metadata = { title: "Privacy and AI · Settings" };

export default async function PrivacySettings() {
  const { workspace, user } = await getActiveSession();
  const isAdmin = user.role === "admin";
  const entitled = phiEntitled(workspace);
  const reviewer = phiOn(workspace) && isPhiReviewer(workspace, user);
  const [rules, log, members, reports, vault] = await Promise.all([
    db.select().from(retentionRules).where(eq(retentionRules.workspaceId, workspace.id)).orderBy(retentionRules.kind, retentionRules.source),
    db.select({ id: deletionLog.id, reason: deletionLog.reason, counts: deletionLog.counts, at: deletionLog.at, by: workspaceUsers.name, byApiKeyId: deletionLog.byApiKeyId })
      .from(deletionLog)
      .leftJoin(workspaceUsers, eq(workspaceUsers.id, deletionLog.byWorkspaceUserId))
      .where(eq(deletionLog.workspaceId, workspace.id))
      .orderBy(desc(deletionLog.at))
      .limit(20),
    entitled
      ? db.select({ id: workspaceUsers.id, name: workspaceUsers.name, role: workspaceUsers.role }).from(workspaceUsers)
          .where(and(eq(workspaceUsers.workspaceId, workspace.id), isNull(workspaceUsers.deactivatedAt))).orderBy(workspaceUsers.name)
      : Promise.resolve([]),
    reviewer
      ? db.select({
          id: phiIncidents.id, shortId: phiIncidents.itemShortId, status: phiIncidents.status, at: phiIncidents.createdAt,
          removed: phiIncidents.removedCount, by: workspaceUsers.name, resolvedBy: resolver.name,
        })
          .from(phiIncidents)
          .leftJoin(workspaceUsers, eq(workspaceUsers.id, phiIncidents.reportedById))
          .leftJoin(resolver, eq(resolver.id, phiIncidents.resolvedById))
          .where(eq(phiIncidents.workspaceId, workspace.id))
          .orderBy(desc(phiIncidents.createdAt)).limit(50)
      : Promise.resolve([]),
    reviewer
      ? db.select({ v: phiVault, shortId: items.shortId, filename: attachments.filename })
          .from(phiVault)
          .leftJoin(items, eq(items.id, phiVault.itemId))
          .leftJoin(attachments, eq(attachments.id, phiVault.attachmentId))
          .where(eq(phiVault.workspaceId, workspace.id))
          .orderBy(desc(phiVault.createdAt)).limit(50)
      : Promise.resolve([]),
  ]);

  const checks = reviewer ? await listSpotChecks(workspace.id, new Map(members.map(m => [m.id, m.name]))) : [];

  return (
    <>
      <AiCard
        isAdmin={isAdmin}
        initial={{ aiDisabled: workspace.aiDisabled, aiFallbackDisabled: workspace.aiFallbackDisabled, aiOffSources: workspace.aiOffSources ?? [] }}
      />
      <RedactionCard isAdmin={isAdmin} initial={workspace.redactKinds} />
      <PhiCard
        isAdmin={isAdmin}
        entitled={entitled}
        vaultReady={vaultReady()}
        members={members.map(m => ({ value: m.id, label: m.role === "admin" ? `${m.name} (admin)` : m.name }))}
        initial={{
          on: workspace.redactKinds.includes("phi"), scanFiles: workspace.phiScanFiles, vault: workspace.phiVault,
          vaultDays: workspace.phiVaultDays, reviewerIds: workspace.phiReviewerIds ?? [],
        }}
      />
      {reviewer && (
        <PhiReviewCard
          reports={reports.map(r => ({ id: r.id, shortId: r.shortId, status: r.status, by: r.by, at: r.at.toISOString(), removed: r.removed, resolvedBy: r.resolvedBy }))}
          vault={vault.map(({ v, shortId, filename }) => ({
            id: v.id, shortId, filename, field: v.field, why: v.why, at: v.createdAt.toISOString(), expiresAt: v.expiresAt ? v.expiresAt.toISOString() : null,
          }))}
          checks={checks}
        />
      )}
      <RetentionCard
        isAdmin={isAdmin}
        rules={rules.map(r => ({ id: r.id, kind: r.kind, source: r.source, days: r.days }))}
        log={log.map(l => ({ id: l.id, reason: l.reason, counts: l.counts, at: l.at.toISOString(), by: l.by ?? (l.byApiKeyId ? "API key" : null) }))}
      />
      <SubjectCard isAdmin={isAdmin} backupDays={backupWindowDays()} />
    </>
  );
}
