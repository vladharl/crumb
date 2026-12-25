import { Card, CardHead } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { CopySnippetButton } from "../../settings/install/CopySnippetButton";
import { loadRecap } from "./load";

// A loop recap to paste into a renewal or QBR email (loadRecap). Copy only;
// Crumb sends nothing. Hidden when there is nothing to say.
export async function AccountRecapTile({ accountId }: { accountId: string }) {
  const { workspace } = await getActiveSession();
  const text = await loadRecap(workspace.id, accountId);
  if (!text) return null;

  return (
    <Card>
      <CardHead title="Update to send" after={<CopySnippetButton snippet={text} label="Copy update" />} />
      <div className="card-body">
        <pre className="text-sm" style={{ margin: 0, whiteSpace: "pre-wrap", fontFamily: "inherit" }}>{text}</pre>
      </div>
    </Card>
  );
}
