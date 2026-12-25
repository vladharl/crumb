import { getActiveSession } from "@/lib/server";
import { getPerms } from "@/lib/permissions-server";
import { can, may } from "@/lib/permissions";
import { maskArrDeep } from "@/lib/arr-mask";
import { loadViews, mayShare, shareWith } from "@/lib/views/db";
import { loadBoard } from "./load";
import { InitiativesBoard } from "./InitiativesBoard";

export async function InitiativesBoardTile() {
  const session = await getActiveSession();
  const { user } = session;
  const nowMs = Date.now();
  const [{ items: initial, lists }, team, views, perms] = await Promise.all([
    loadBoard(session, nowMs), shareWith(session), loadViews(session, "roadmap"), getPerms(),
  ]);
  // A role without "See ARR" gets stand-ins (lib/arr-mask).
  const arrHidden = !can(perms, "arr.view");
  return (
    <InitiativesBoard
      initial={arrHidden ? maskArrDeep(initial) : initial}
      canManage={may(user, "roadmap.edit")}
      lists={lists}
      views={views}
      team={team}
      canShare={mayShare(session, "roadmap")}
      arrHidden={arrHidden}
      meId={user.id}
      nowMs={nowMs}
    />
  );
}
