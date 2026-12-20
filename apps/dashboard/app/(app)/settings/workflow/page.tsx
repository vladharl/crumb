import { asc, eq } from "drizzle-orm";
import { db, productAreas, queues, routingRules, workspaceUsers } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { decisionLogOn } from "@/lib/workflow";
import { WorkflowPanel } from "./WorkflowPanel";

export const dynamic = "force-dynamic";
export const metadata = { title: "Workflow · Settings" };

const MAX_DEPTH = 8;

export default async function WorkflowPage() {
  const { workspace, user } = await getActiveSession();
  const [queueRows, ruleRows, members, nodes] = await Promise.all([
    db.select().from(queues).where(eq(queues.workspaceId, workspace.id)).orderBy(asc(queues.name)),
    db.select().from(routingRules).where(eq(routingRules.workspaceId, workspace.id)).orderBy(asc(routingRules.position)),
    db.select({ id: workspaceUsers.id, name: workspaceUsers.name }).from(workspaceUsers)
      .where(eq(workspaceUsers.workspaceId, workspace.id)).orderBy(asc(workspaceUsers.name)),
    db.select({ id: productAreas.id, name: productAreas.name, parentId: productAreas.parentId }).from(productAreas)
      .where(eq(productAreas.workspaceId, workspace.id)),
  ]);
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
        id: r.id, name: r.name, match: r.match, queueId: r.queueId, assigneeId: r.assigneeId, setType: r.setType, enabled: r.enabled,
      }))}
      members={members.map(m => ({ value: m.id, label: m.name }))}
      areas={areas}
    />
  );
}
