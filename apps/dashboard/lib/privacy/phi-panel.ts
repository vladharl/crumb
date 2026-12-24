import type { SessionUser } from "@/lib/auth";
import "server-only";
import { and, desc, eq, or, inArray } from "drizzle-orm";
import { db, items, replies, attachments, phiVault, phiIncidents, workspaceUsers, type Workspace } from "@crumb/db";
import { isPhiReviewer, phiOn } from "./phi-gate";

// What the thread's Health information card shows (PhiPanel). Null when
// health information protection is off for the workspace.

export type PhiOriginalRow = { id: string; field: string; why: string; kinds: string[]; at: string; expiresAt: string | null; filename: string | null };
export type PhiPanelData = {
  itemId: string;
  reviewer: boolean;
  quarantine: { incidentId: string; reportedBy: string | null; note: string; at: string } | null;
  originals: PhiOriginalRow[];
};

export async function loadPhiPanel(ws: Workspace, user: Pick<SessionUser, "id" | "role" | "perms">, shortId: string): Promise<PhiPanelData | null> {
  if (!phiOn(ws)) return null;
  const [item] = await db.select({ id: items.id, quarantinedAt: items.quarantinedAt }).from(items)
    .where(and(eq(items.workspaceId, ws.id), eq(items.shortId, shortId))).limit(1);
  if (!item) return null;
  const reviewer = isPhiReviewer(user);

  const [inc] = item.quarantinedAt
    ? await db.select({ id: phiIncidents.id, note: phiIncidents.note, at: phiIncidents.createdAt, by: workspaceUsers.name })
        .from(phiIncidents)
        .leftJoin(workspaceUsers, eq(workspaceUsers.id, phiIncidents.reportedById))
        .where(and(eq(phiIncidents.itemId, item.id), eq(phiIncidents.status, "open")))
        .orderBy(desc(phiIncidents.createdAt)).limit(1)
    : [];

  let originals: PhiOriginalRow[] = [];
  if (reviewer) {
    const files = db.select({ id: attachments.id }).from(attachments)
      .innerJoin(replies, eq(replies.id, attachments.replyId)).where(eq(replies.itemId, item.id));
    const rows = await db.select({ v: phiVault, filename: attachments.filename })
      .from(phiVault)
      .leftJoin(attachments, eq(attachments.id, phiVault.attachmentId))
      .where(and(eq(phiVault.workspaceId, ws.id), or(eq(phiVault.itemId, item.id), inArray(phiVault.attachmentId, files))))
      .orderBy(desc(phiVault.createdAt)).limit(50);
    originals = rows.map(({ v, filename }) => ({
      id: v.id, field: v.field, why: v.why, kinds: v.kinds, at: v.createdAt.toISOString(),
      expiresAt: v.expiresAt ? v.expiresAt.toISOString() : null, filename,
    }));
  }

  return {
    itemId: item.id,
    reviewer,
    quarantine: inc ? { incidentId: inc.id, reportedBy: inc.by, note: inc.note, at: inc.at.toISOString() } : null,
    originals,
  };
}
