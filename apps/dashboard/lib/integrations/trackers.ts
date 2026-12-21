import "server-only";
import { eq, sql } from "drizzle-orm";
import { db, workspaces } from "@crumb/db";
import { log } from "@/lib/log";

// Shared bits for the token-connected trackers (Azure DevOps, ServiceNow).

export type TrackerKind = "azure_devops" | "servicenow";
const KEY: Record<TrackerKind, "azureDevops" | "servicenow"> = { azure_devops: "azureDevops", servicenow: "servicenow" };

// The tracker refused the stored credential. The card then asks for a new one.
export class TrackerAuthError extends Error {
  readonly tracker: TrackerKind;
  constructor(tracker: TrackerKind) {
    super(`tracker_auth_failed:${tracker}`);
    this.name = "TrackerAuthError";
    this.tracker = tracker;
  }
}

export async function markBroken(workspaceId: string, tracker: TrackerKind): Promise<void> {
  const k = KEY[tracker];
  await db.update(workspaces)
    .set({ trackers: sql`jsonb_set(${workspaces.trackers}, ${`{${k},brokenAt}`}::text[], to_jsonb(${new Date().toISOString()}::text))` })
    .where(eq(workspaces.id, workspaceId));
  log.warn("tracker credential refused", { scope: "crumb/trackers", workspaceId, tracker });
}
