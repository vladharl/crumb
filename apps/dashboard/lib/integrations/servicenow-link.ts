import "server-only";
import { and, eq } from "drizzle-orm";
import { db, items, workspaces } from "@crumb/db";
import * as Sn from "@/lib/integrations/servicenow";
import { TrackerAuthError } from "@/lib/integrations/trackers";
import { linkTicket } from "@/lib/item-tickets";
import { log } from "@/lib/log";

// Marks a ServiceNow case linked because the case became feedback (not a
// ticket the team filed): lib/tracker-sync.ts reads it to skip the case's
// state and evidence notes. See lib/integrations/servicenow-csm.ts.
export const CSM_PROJECT = "csm";

// A case that became (or joined) a request: link it, and say so on the case.
// Called wherever a "servicenow" capture is accepted (Autopilot or a person).
export async function linkCsmCapture(workspaceId: string, itemId: string, rawMeta: string | null): Promise<void> {
  if (!rawMeta) return;
  const meta = JSON.parse(rawMeta) as { url?: string; number?: string; sysId?: string; state?: string };
  if (!meta.sysId || !meta.number) return;
  const [row] = await db
    .select({ trackers: workspaces.trackers, shortId: items.shortId })
    .from(items)
    .innerJoin(workspaces, eq(workspaces.id, items.workspaceId))
    .where(and(eq(items.id, itemId), eq(items.workspaceId, workspaceId)))
    .limit(1);
  const sn = row?.trackers?.servicenow;
  if (!sn) return;
  const linked = await linkTicket(workspaceId, itemId, {
    provider: "servicenow", key: meta.number, uid: Sn.snUid(sn, Sn.CASE_TABLE, meta.sysId),
    url: meta.url ?? null, status: meta.state || "Open", project: CSM_PROJECT,
  });
  if (!linked) return;
  try {
    await Sn.addWorkNote(sn, Sn.CASE_TABLE, meta.sysId, `Crumb: filed as feedback ${row!.shortId}. Status updates will be noted here.`);
  } catch (err) {
    if (!(err instanceof TrackerAuthError)) log.warn("csm work note failed", { scope: "crumb/servicenow", workspaceId, err: String(err) });
  }
}
