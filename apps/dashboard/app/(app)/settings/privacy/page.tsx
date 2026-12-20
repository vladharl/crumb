import { desc, eq } from "drizzle-orm";
import { db, retentionRules, deletionLog, workspaceUsers } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { backupWindowDays } from "@/lib/privacy/subject";
import { AiCard, RedactionCard, RetentionCard, SubjectCard } from "./PrivacyCards";

export const dynamic = "force-dynamic";
export const metadata = { title: "Privacy and AI · Settings" };

export default async function PrivacySettings() {
  const { workspace, user } = await getActiveSession();
  const isAdmin = user.role === "admin";
  const [rules, log] = await Promise.all([
    db.select().from(retentionRules).where(eq(retentionRules.workspaceId, workspace.id)).orderBy(retentionRules.kind, retentionRules.source),
    db.select({ id: deletionLog.id, reason: deletionLog.reason, counts: deletionLog.counts, at: deletionLog.at, by: workspaceUsers.name, byApiKeyId: deletionLog.byApiKeyId })
      .from(deletionLog)
      .leftJoin(workspaceUsers, eq(workspaceUsers.id, deletionLog.byWorkspaceUserId))
      .where(eq(deletionLog.workspaceId, workspace.id))
      .orderBy(desc(deletionLog.at))
      .limit(20),
  ]);

  return (
    <>
      <AiCard
        isAdmin={isAdmin}
        initial={{ aiDisabled: workspace.aiDisabled, aiFallbackDisabled: workspace.aiFallbackDisabled, aiOffSources: workspace.aiOffSources ?? [] }}
      />
      <RedactionCard isAdmin={isAdmin} initial={workspace.redactKinds} />
      <RetentionCard
        isAdmin={isAdmin}
        rules={rules.map(r => ({ id: r.id, kind: r.kind, source: r.source, days: r.days }))}
        log={log.map(l => ({ id: l.id, reason: l.reason, counts: l.counts, at: l.at.toISOString(), by: l.by ?? (l.byApiKeyId ? "API key" : null) }))}
      />
      <SubjectCard isAdmin={isAdmin} backupDays={backupWindowDays()} />
    </>
  );
}
