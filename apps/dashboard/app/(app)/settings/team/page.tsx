import { isDemo } from "@/lib/demo";
import { may } from "@/lib/permissions";
import { getActiveSession } from "@/lib/server";
import { loadMine, loadTeam } from "@/lib/team/load";
import { MyAccess } from "./MyAccess";
import { TeamView } from "./TeamView";

export const dynamic = "force-dynamic";
export const metadata = { title: "Team & roles · Settings" };

export default async function SettingsTeamPage() {
  const session = await getActiveSession();
  if (may(session.user, "team.manage") || isDemo(session.workspace)) return <TeamView view={await loadTeam(session)} now={new Date().toISOString()} />;
  return <MyAccess mine={await loadMine(session)} />;
}
