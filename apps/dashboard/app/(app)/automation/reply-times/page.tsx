import { may } from "@/lib/permissions";
import { asc, eq } from "drizzle-orm";
import { PageHead } from "@crumb/ui";
import { db, queues, workspaceUsers } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { Info } from "../../insights/charts";
import { Teams } from "./Teams";

export const dynamic = "force-dynamic";
export const metadata = { title: "Reply times · Automation" };

export default async function ReplyTimes() {
  const { workspace, user } = await getActiveSession();
  const [teams, people] = await Promise.all([
    db.select().from(queues).where(eq(queues.workspaceId, workspace.id)).orderBy(asc(queues.name)),
    db.select({ value: workspaceUsers.id, label: workspaceUsers.name }).from(workspaceUsers).where(eq(workspaceUsers.workspaceId, workspace.id)).orderBy(asc(workspaceUsers.name)),
  ]);
  return (
    <>
      <PageHead title={<>Reply times <Info label="How reply times work">How soon each team should answer a customer. It sets the due time in the inbox, counted from the last message. Crumb sends a reminder before the first answer is late.</Info></>} />
      <Teams
        canEdit={may(user, "rules.manage") && !isDemo(workspace)}
        usual={workspace.firstReplyTargetHours ?? 24}
        people={people}
        teams={teams.map(t => ({ id: t.id, name: t.name, hours: t.replyTargetHours, ownerId: t.ownerWorkspaceUserId }))}
      />
    </>
  );
}
