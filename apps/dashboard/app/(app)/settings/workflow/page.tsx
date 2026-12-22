import { asc, eq } from "drizzle-orm";
import { db, productAreas, queues, routingRules, workspaceUsers } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { decisionLogOn } from "@/lib/workflow";
import { readAgent } from "@/lib/agent/config";
import { hasFeature } from "@/lib/entitlements";
import { readFixAuto } from "@/lib/fix/auto";
import { fixConfigured } from "@/lib/ai/fix";
import { flowTally } from "@/lib/flow/run";
import { agentRuns } from "@crumb/db";
import { desc } from "drizzle-orm";
import { WorkflowPanel } from "./WorkflowPanel";

export const dynamic = "force-dynamic";
export const metadata = { title: "Routing · Settings" };

const MAX_DEPTH = 8;

export default async function WorkflowPage() {
  const { workspace, user } = await getActiveSession();
  const [queueRows, ruleRows, members, nodes, lastRuns, tally] = await Promise.all([
    db.select().from(queues).where(eq(queues.workspaceId, workspace.id)).orderBy(asc(queues.name)),
    db.select().from(routingRules).where(eq(routingRules.workspaceId, workspace.id)).orderBy(asc(routingRules.position)),
    db.select({ id: workspaceUsers.id, name: workspaceUsers.name }).from(workspaceUsers)
      .where(eq(workspaceUsers.workspaceId, workspace.id)).orderBy(asc(workspaceUsers.name)),
    db.select({ id: productAreas.id, name: productAreas.name, parentId: productAreas.parentId }).from(productAreas)
      .where(eq(productAreas.workspaceId, workspace.id)),
    db.select({ at: agentRuns.finishedAt, proposed: agentRuns.proposed }).from(agentRuns)
      .where(eq(agentRuns.workspaceId, workspace.id)).orderBy(desc(agentRuns.startedAt)).limit(1),
    flowTally(workspace.id),
  ]);
  const agent = readAgent(workspace.agent);
  const fix = readFixAuto(workspace.fix, workspace.githubDefaultRepo);
  const byId = new Map(nodes.map(n => [n.id, n]));
  const pathOf = (n: typeof nodes[number]) => {
    const parts = [n.name];
    for (let p = byId.get(n.parentId ?? ""), k = 0; p && k < MAX_DEPTH; p = byId.get(p.parentId ?? ""), k++) parts.unshift(p.name);
    return parts.join(" / ");
  };
  const areas = nodes.map(n => ({ value: n.id, label: pathOf(n) })).sort((a, b) => a.label.localeCompare(b.label));
  return (
    <WorkflowPanel
      canEdit={user.role === "admin" && !isDemo(workspace)}
      decisionLog={decisionLogOn(workspace.workflow)}
      defaultHours={workspace.firstReplyTargetHours ?? 24}
      queues={queueRows.map(q => ({ id: q.id, name: q.name, hours: q.replyTargetHours, ownerId: q.ownerWorkspaceUserId }))}
      rules={ruleRows.map(r => ({
        id: r.id, name: r.name, match: r.match, queueId: r.queueId, assigneeId: r.assigneeId, setType: r.setType, outcome: r.outcome, enabled: r.enabled,
      }))}
      members={members.map(m => ({ value: m.id, label: m.name }))}
      areas={areas}
      canStop={user.role === "pm" && !isDemo(workspace)}
      autoFix={fixConfigured() && hasFeature(workspace, "ai") ? {
        repo: workspace.githubAppInstallId ? workspace.githubDefaultRepo : null,
        dial: fix.dial, limits: fix.limits, paused: fix.paused, tally,
      } : null}
      agent={hasFeature(workspace, "ai") ? {
        on: agent.on,
        checks: [...agent.checks],
        lastRunAt: lastRuns[0]?.at ? new Date(lastRuns[0].at).toISOString() : null,
      } : null}
    />
  );
}
