import { Suspense } from "react";
import { and, asc, desc, eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { PageHead, SkeletonLine } from "@crumb/ui";
import { agentRuns, db, routingRules, type Workspace } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { hasFeature } from "@/lib/entitlements";
import { readAgent } from "@/lib/agent/config";
import { fixConfigured } from "@/lib/ai/fix";
import { readFixAuto } from "@/lib/fix/auto";
import { fixAvailable, fixSetup } from "@/lib/fix/run";
import { flowTally } from "@/lib/flow/run";
import { Info } from "../../insights/charts";
import { AutoFixCard } from "./AutoFixCard";
import { RepoSteps } from "./RepoSteps";
import { ReviewerCard } from "./ReviewerCard";
import { TestCustomer } from "./TestCustomer";

export const dynamic = "force-dynamic";
export const metadata = { title: "Auto-fix · Automation" };

async function Steps({ ws, repo, ship }: { ws: Workspace; repo: string; ship: boolean }) {
  return <RepoSteps repo={repo} setup={await fixSetup(ws, ship)} ship={ship} />;
}

export default async function AutoFix() {
  const { workspace, user } = await getActiveSession();
  if (!hasFeature(workspace, "ai")) redirect("/automation");
  const [tally, [last], rules] = await Promise.all([
    flowTally(workspace.id),
    db.select({ at: agentRuns.finishedAt }).from(agentRuns).where(eq(agentRuns.workspaceId, workspace.id)).orderBy(desc(agentRuns.startedAt)).limit(1),
    db.select({ id: routingRules.id, name: routingRules.name }).from(routingRules)
      .where(and(eq(routingRules.workspaceId, workspace.id), eq(routingRules.enabled, true), eq(routingRules.outcome, "fix"))).orderBy(asc(routingRules.position)),
  ]);
  const fix = readFixAuto(workspace.fix, workspace.githubDefaultRepo);
  const agent = readAgent(workspace.agent);
  const canEdit = user.role === "admin" && !isDemo(workspace);
  const repo = workspace.githubAppInstallId ? workspace.githubDefaultRepo : null;
  const setUp = canEdit && repo && fixAvailable(workspace) ? repo : null;
  // Only the test customer's fixes may do without an approval, so the ruleset
  // needs one as soon as real customers' bugs are fixed too.
  const ship = fix.mode === "ship" && fix.dial !== "draft";
  return (
    <>
      <PageHead title={<>Auto-fix <Info label="How auto-fix works">Crumb writes small code fixes on GitHub. An engineer approves every fix for a real customer before it goes live.</Info></>} />
      {fixConfigured() && (
        <AutoFixCard key={`${repo} ${fix.limits.never.join()}`} canEdit={canEdit} canStop={user.role === "pm" && !isDemo(workspace)} view={{
          repo, rules, dial: fix.dial, limits: fix.limits, paused: fix.paused, tally,
        }}
          testOn={fix.mode !== "off"}
          steps={setUp && <Suspense fallback={<SkeletonLine width={140} />}><Steps ws={workspace} repo={setUp} ship={ship} /></Suspense>}
          test={setUp && <TestCustomer repo={setUp} mode={fix.mode} testUrl={fix.testUrl} />} />
      )}
      <ReviewerCard canEdit={canEdit} on={agent.on} checks={[...agent.checks]} lastRunAt={last?.at ? new Date(last.at).toISOString() : null} />
    </>
  );
}
