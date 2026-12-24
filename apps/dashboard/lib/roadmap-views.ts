import "server-only";
import { randomBytes } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db, accounts, roadmapViews, workspaces } from "@crumb/db";

// Roadmaps per audience: a private link to the roadmap for one customer, a
// partner or the board. The token in the link is the only key, so it is long
// and random. A revoked link stays revoked.

export const newToken = () => randomBytes(24).toString("base64url");

export type ViewRow = {
  id: string; name: string; token: string; accountId: string | null; accountName: string | null;
  includeUnpublished: boolean; lastViewedAt: Date | null; createdAt: Date;
};

export async function listViews(workspaceId: string): Promise<ViewRow[]> {
  return db
    .select({
      id: roadmapViews.id, name: roadmapViews.name, token: roadmapViews.token, accountId: roadmapViews.accountId,
      accountName: accounts.name, includeUnpublished: roadmapViews.includeUnpublished,
      lastViewedAt: roadmapViews.lastViewedAt, createdAt: roadmapViews.createdAt,
    })
    .from(roadmapViews)
    .leftJoin(accounts, eq(accounts.id, roadmapViews.accountId))
    .where(and(eq(roadmapViews.workspaceId, workspaceId), isNull(roadmapViews.revokedAt)))
    .orderBy(desc(roadmapViews.createdAt));
}

// The view and its workspace for /r/<token>. Null when the token is unknown
// or revoked. Public pages need not be on: the link is the permission.
export async function viewByToken(token: string) {
  if (!/^[\w-]{20,64}$/.test(token)) return null;
  const [row] = await db
    .select({
      id: roadmapViews.id, name: roadmapViews.name, accountId: roadmapViews.accountId,
      includeUnpublished: roadmapViews.includeUnpublished, revokedAt: roadmapViews.revokedAt,
      ws: { id: workspaces.id, slug: workspaces.slug, name: workspaces.name, accent: workspaces.accent, planId: workspaces.planId, subscriptionStatus: workspaces.subscriptionStatus, trialEndsAt: workspaces.trialEndsAt, portal: workspaces.portal, locale: workspaces.locale },
    })
    .from(roadmapViews)
    .innerJoin(workspaces, eq(workspaces.id, roadmapViews.workspaceId))
    .where(eq(roadmapViews.token, token))
    .limit(1);
  if (!row || row.revokedAt) return null;
  await db.update(roadmapViews).set({ lastViewedAt: new Date() }).where(eq(roadmapViews.id, row.id));
  return row;
}
