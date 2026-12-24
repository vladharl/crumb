import { may } from "@/lib/permissions";
import { Suspense } from "react";
import { and, asc, desc, eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { PageHead, SkeletonLine } from "@crumb/ui";
import { agentRuns, db, routingRules, type Workspace } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { hasFeature } from "@/lib/entitlements";
import { isCloud } from "@/lib/tier";
import { UpgradeNotice } from "@/components/UpgradeNotice";
import { readAgent } from "@/lib/agent/config";
import { fixConfigured } from "@/lib/ai/fix";
import { readFixAuto, type Dial } from "@/lib/fix/auto";
import { fixAvailable, fixSetup } from "@/lib/fix/run";
import { flowTally } from "@/lib/flow/run";
import { Info } from "../../insights/charts";
import { AutoFixCard } from "./AutoFixCard";
import { RepoSteps } from "./RepoSteps";
import { ReviewerCard } from "./ReviewerCard";

export const dynamic = "force-dynamic";
export const metadata = { title: "Auto-fix · Automation" };

async function Steps({ ws, repo, dial }: { ws: Workspace; repo: string; dial: Dial }) {
  return <RepoSteps repo={repo} setup={await fixSetup(ws)} dial={dial} />;
}

export default async function AutoFix() {
  const { workspace, user } = await getActiveSession();
  if (!hasFeature(workspace, "ai_agents")) redirect("/automation");
  const [tally, [last], rules] = await Promise.all([
    flowTally(workspace.id),
    db.select({ at: agentRuns.finishedAt }).from(agentRuns).where(eq(agentRuns.workspaceId, workspace.id)).orderBy(desc(agentRuns.startedAt)).limit(1),
    db.select({ id: routingRules.id, name: routingRules.name }).from(routingRules)
      .where(and(eq(routingRules.workspaceId, workspace.id), eq(routingRules.enabled, true), eq(routingRules.outcome, "fix"))).orderBy(asc(routingRules.position)),
  ]);
  const fix = readFixAuto(workspace.fix, workspace.githubDefaultRepo);
  const agent = readAgent(workspace.agent);
  const canEdit = may(user, "rules.manage") && !isDemo(workspace);
  // The demo shows a repository; nothing is connected behind it.
  const repo = workspace.githubAppInstallId || isDemo(workspace) ? workspace.githubDefaultRepo : null;
  const setUp = canEdit && repo && fixAvailable(workspace) ? repo : null;
  const auto = hasFeature(workspace, "auto_fix");
  return (
    <>
      <PageHead title={<>Auto-fix <Info label="How auto-fix works">Crumb writes small code fixes on GitHub. A teammate approves each one, unless you let fixes ship without approval.</Info></>} />
      {fixConfigured() && (
        <AutoFixCard key={repo} canEdit={canEdit} canStop={!canEdit && may(user, "requests.edit") && !isDemo(workspace)} view={{
          repo, rules, dial: fix.dial, limits: fix.limits, paused: fix.paused, tally,
        }}
          auto={auto} upgrade={!auto && isCloud() ? <UpgradeNotice feature="auto_fix" /> : null}
          steps={setUp && <Suspense fallback={<SkeletonLine width={140} />}><Steps ws={workspace} repo={setUp} dial={fix.dial} /></Suspense>} />
      )}
      <ReviewerCard canEdit={canEdit} on={agent.on} checks={[...agent.checks]} lastRunAt={last?.at ? new Date(last.at).toISOString() : null} />
    </>
  );
}
