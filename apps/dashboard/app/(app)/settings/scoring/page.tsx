import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { listFields } from "@/lib/custom-fields-db";
import { getPerms } from "@/lib/permissions-server";
import { can, may } from "@/lib/permissions";
import { loopTurn, waitingDays, waitingSince } from "@/lib/loop";
import { scoreInputs } from "@/lib/scoring";
import { scoreFields } from "@/lib/scoring-config";
import { loadItems } from "../../inbox/InboxTableTile";
import { ScoringPanel, type PreviewRow } from "./ScoringPanel";

export const dynamic = "force-dynamic";
export const metadata = { title: "Scoring · Settings" };

const PREVIEW_MAX = 400;

export default async function ScoringPage() {
  const { workspace, user } = await getActiveSession();
  const [itemDefs, accountDefs, perms, rows] = await Promise.all([
    listFields(workspace.id, "item"),
    listFields(workspace.id, "account"),
    getPerms(),
    loadItems(workspace.id),
  ]);
  const arrHidden = !can(perms, "arr.view");
  const fields = scoreFields(itemDefs, accountDefs);
  const now = Date.now();
  // Open requests (not merged away) with the inputs a formula reads, for the
  // live preview. Dollar inputs stay out for a role that can't see ARR.
  const preview: PreviewRow[] = rows
    .filter(r => r.mergedIntoId === null && loopTurn(r) !== "closed")
    .slice(0, PREVIEW_MAX)
    .map(r => {
      const wait = loopTurn(r) === "yours" ? waitingDays(waitingSince(r), now) : 0;
      const input = scoreInputs(r, wait, fields, now);
      if (arrHidden) { delete input.vars.arr; delete input.vars.pipeline; delete input.vars.won; }
      return { shortId: r.shortId, title: r.title, accountName: r.accountName, input };
    });
  return (
    <ScoringPanel
      initial={workspace.scoring ?? { preset: "revenue" }}
      canEdit={may(user, "settings.manage") && !isDemo(workspace)}
      fieldLabels={fields.map(f => f.label)}
      preview={preview}
      arrHidden={arrHidden}
    />
  );
}
