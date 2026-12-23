import { desc, eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { PageHead } from "@crumb/ui";
import { agentRuns, db } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { hasFeature } from "@/lib/entitlements";
import { readAgent } from "@/lib/agent/config";
import { fixConfigured } from "@/lib/ai/fix";
import { readFixAuto } from "@/lib/fix/auto";
import { flowTally } from "@/lib/flow/run";
import { Info } from "../../insights/charts";
import { AutoFixCard } from "./AutoFixCard";
import { ReviewerCard } from "./ReviewerCard";

export const dynamic = "force-dynamic";
export const metadata = { title: "Auto-fix · Automation" };

export default async function AutoFix() {
  const { workspace, user } = await getActiveSession();
  if (!hasFeature(workspace, "ai")) redirect("/automation");
  const [tally, [last]] = await Promise.all([
    flowTally(workspace.id),
    db.select({ at: agentRuns.finishedAt }).from(agentRuns).where(eq(agentRuns.workspaceId, workspace.id)).orderBy(desc(agentRuns.startedAt)).limit(1),
  ]);
  const fix = readFixAuto(workspace.fix, workspace.githubDefaultRepo);
  const agent = readAgent(workspace.agent);
  const canEdit = user.role === "admin" && !isDemo(workspace);
  return (
    <>
      <PageHead title={<>Auto-fix <Info label="How auto-fix works">Crumb writes small code fixes on GitHub. An engineer approves every fix for a real customer before it goes live.</Info></>} />
      {fixConfigured() && (
        <AutoFixCard key={fix.limits.never.join()} canEdit={canEdit} canStop={user.role === "pm" && !isDemo(workspace)} view={{
          repo: workspace.githubAppInstallId ? workspace.githubDefaultRepo : null,
          dial: fix.dial, limits: fix.limits, paused: fix.paused, tally,
        }} />
      )}
      <ReviewerCard canEdit={canEdit} on={agent.on} checks={[...agent.checks]} lastRunAt={last?.at ? new Date(last.at).toISOString() : null} />
    </>
  );
}
