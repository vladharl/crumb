import { may } from "@/lib/permissions";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { db, queues, routingRules, workspaceUsers } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { hasFeature } from "@/lib/entitlements";
import { areaOptions } from "@/lib/flow/areas";
import { notOfferedInUse } from "@/lib/integrations/feedback/in-use";
import { RuleEditor } from "./RuleEditor";

export const dynamic = "force-dynamic";
export const metadata = { title: "Rule · Automation" };

const UUID = /^[0-9a-f-]{36}$/i;

export default async function RulePage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const { workspace, user } = await getActiveSession();
  if (!may(user, "rules.manage") || isDemo(workspace)) redirect("/automation");
  const isNew = params.id === "new";
  if (!isNew && !UUID.test(params.id)) notFound();
  const [[rule], teams, people, areas, sourcesInUse] = await Promise.all([
    isNew ? [] : db.select().from(routingRules).where(and(eq(routingRules.id, params.id), eq(routingRules.workspaceId, workspace.id))).limit(1),
    db.select({ value: queues.id, label: queues.name }).from(queues).where(eq(queues.workspaceId, workspace.id)).orderBy(asc(queues.name)),
    db.select({ value: workspaceUsers.id, label: workspaceUsers.name }).from(workspaceUsers).where(eq(workspaceUsers.workspaceId, workspace.id)).orderBy(asc(workspaceUsers.name)),
    areaOptions(workspace.id),
    notOfferedInUse(workspace.id),
  ]);
  if (!isNew && !rule) notFound();
  return (
    <>
      <Link href="/automation" className="text-sm muted" style={{ textDecoration: "none" }}>← Who gets what</Link>
      <RuleEditor
        initial={rule ? {
          id: rule.id, name: rule.name, match: rule.match, queueId: rule.queueId, assigneeId: rule.assigneeId, setType: rule.setType, outcome: rule.outcome, enabled: rule.enabled,
        } : null}
        teams={teams} people={people} areas={areas} sourcesInUse={sourcesInUse} canFix={hasFeature(workspace, "auto_fix")}
      />
    </>
  );
}
