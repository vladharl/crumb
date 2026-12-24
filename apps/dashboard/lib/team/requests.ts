import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { accessRequests, db, workspaceUsers } from "@crumb/db";
import { isPermission } from "@/lib/permissions";
import type { RequestView } from "./types";

/** Requests for access that nobody answered yet, oldest first. */
export async function openRequests(workspaceId: string): Promise<RequestView[]> {
  const rows = await db.select({ id: accessRequests.id, memberId: accessRequests.workspaceUserId, name: workspaceUsers.name, perm: accessRequests.permission, days: accessRequests.days, why: accessRequests.why, at: accessRequests.createdAt })
    .from(accessRequests).innerJoin(workspaceUsers, eq(workspaceUsers.id, accessRequests.workspaceUserId))
    .where(and(eq(accessRequests.workspaceId, workspaceId), eq(accessRequests.status, "open"))).orderBy(asc(accessRequests.createdAt));
  return rows.flatMap((r) => (isPermission(r.perm) ? [{ ...r, perm: r.perm, at: r.at.toISOString() }] : []));
}
