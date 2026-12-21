import "server-only";
import { linkGithubCapture } from "@/lib/integrations/github-ingest";
import { linkCsmCapture } from "@/lib/integrations/servicenow-link";

// When a pulled record becomes (or joins) a request, some sources link back:
// a GitHub issue or discussion, a ServiceNow case. Their status updates then
// reach the source. Never fails the accept.
export async function linkCaptureSource(
  workspaceId: string, source: string, itemId: string, externalId: string | null, rawMeta: string | null,
): Promise<void> {
  try {
    if (source === "github") await linkGithubCapture(workspaceId, itemId, externalId, rawMeta);
    else if (source === "servicenow") await linkCsmCapture(workspaceId, itemId, rawMeta);
  } catch { /* best effort */ }
}
