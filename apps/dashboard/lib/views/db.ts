import "server-only";
import { and, asc, eq, exists, isNull, or, sql, type SQL } from "drizzle-orm";
import { db, savedViewPeople, savedViews, workspaceUsers } from "@crumb/db";
import { may, type Permission } from "@/lib/permissions";
import type { Session } from "@/lib/auth";
import type { Audience, Page, SavedView } from "./url";

/** Sharing a view changes what teammates see, so it takes the page's edit access. Anyone can keep views for themselves. */
export const SHARES: Record<Page, Permission> = { roadmap: "roadmap.edit", inbox: "requests.edit" };
export const mayShare = (s: Session, page: Page) => may(s.user, SHARES[page]);

/**
 * The views this person looks after: the ones they made, and for whoever
 * manages the workspace, shared ones whose maker has left.
 */
export const ownViews = (s: Session): SQL => and(
  eq(savedViews.workspaceId, s.workspace.id),
  may(s.user, "settings.manage")
    ? or(eq(savedViews.workspaceUserId, s.user.id), and(isNull(savedViews.workspaceUserId), sql`${savedViews.audience} <> 'me'`))
    : eq(savedViews.workspaceUserId, s.user.id),
)!;

/** The page's views this person can open. */
export async function loadViews(s: Session, page: Page): Promise<SavedView[]> {
  const picked = db.select({ one: sql`1` }).from(savedViewPeople)
    .where(and(eq(savedViewPeople.viewId, savedViews.id), eq(savedViewPeople.workspaceUserId, s.user.id)));
  const rows = await db.select({
    id: savedViews.id, name: savedViews.name, query: savedViews.query, audience: savedViews.audience,
    mine: sql<boolean>`${ownViews(s)}`,
    people: sql<string[]>`array(select p.workspace_user_id::text from saved_view_people p where p.view_id = saved_views.id)`,
  }).from(savedViews)
    .where(and(eq(savedViews.workspaceId, s.workspace.id), eq(savedViews.page, page),
      or(ownViews(s), eq(savedViews.audience, "everyone"), and(eq(savedViews.audience, "some"), exists(picked)))))
    .orderBy(asc(savedViews.name));
  return rows.map(r => ({ ...r, audience: r.audience as Audience, people: r.mine ? r.people : [] }));
}

/** The teammates a view can be shared with. */
export async function shareWith(s: Session): Promise<Array<{ id: string; name: string }>> {
  return db.select({ id: workspaceUsers.id, name: workspaceUsers.name }).from(workspaceUsers)
    .where(and(eq(workspaceUsers.workspaceId, s.workspace.id), isNull(workspaceUsers.deactivatedAt), sql`${workspaceUsers.id} <> ${s.user.id}`))
    .orderBy(asc(workspaceUsers.name));
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
/** Someone is leaving: the views only they could open go with them. Shared ones stay for the team. */
export const dropOwnViews = (tx: Tx, userId: string) =>
  tx.delete(savedViews).where(and(eq(savedViews.workspaceUserId, userId), eq(savedViews.audience, "me")));
