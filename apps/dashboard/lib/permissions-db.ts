import "server-only";
import { and, eq, isNull, or, sql, type SQL } from "drizzle-orm";
import { db, accessGrants, customRoles, workspaceUsers, workspaces, type WorkspaceUser } from "@crumb/db";
import { isDemo } from "./demo";
import { builtInAllow, customAllow, denied, roleLabel, type Permission, type Perms } from "./permissions";

// Permission lookups with no request context, for sign-in, API keys and
// background work. lib/permissions-server adds the signed-in teammate's helpers.

/** Extra access that counts now: not taken back, not past its end. */
export const liveGrant = (): SQL => and(isNull(accessGrants.endedAt), or(isNull(accessGrants.expiresAt), sql`${accessGrants.expiresAt} > now()`))!;

/** Someone whose access works now: not turned off, not past their end date. */
export const hasAccess = (): SQL => and(isNull(workspaceUsers.deactivatedAt), or(isNull(workspaceUsers.accessEndsAt), sql`${workspaceUsers.accessEndsAt} > now()`))!;

/** Joins custom_roles: the person's custom role, or their workspace's own version of the built-in one. */
export const theirRole = (): SQL => and(eq(customRoles.workspaceId, workspaceUsers.workspaceId),
  or(eq(customRoles.id, workspaceUsers.customRoleId), and(isNull(workspaceUsers.customRoleId), eq(customRoles.builtIn, workspaceUsers.role))))!;

type Role = { name: string; baseRole: string; deny: string[]; allow: string[] | null };

/** A person's access from their role, their custom role and what was added. */
export function permsOf(user: { role: string; isOwner: boolean; customRoleId: string | null }, custom: Role | null, extra: readonly string[] = []): Perms {
  if (user.isOwner) return { role: "owner", roleName: "Owner", deny: new Set() };
  // A custom role that can't be read gives nothing.
  const allow: readonly string[] = custom ? customAllow(custom) : user.customRoleId ? [] : builtInAllow(user.role);
  return { role: user.role, roleName: user.customRoleId ? custom?.name ?? "Viewer" : roleLabel(user.role), deny: denied([...allow, ...extra]) };
}

// The public demo shows sample data, so its visitor sees all of it.
export const demoAllow = (ws: { slug: string }): Permission[] => (isDemo(ws) ? ["arr.view", "data.export", "recordings.view"] : []);

/** A teammate's permissions now. Uses the ones a session already carries. */
export async function permsFor(user: Pick<WorkspaceUser, "id"> & { perms?: Perms }): Promise<Perms> {
  if (user.perms) return user.perms;
  const [row] = await db.select({ user: workspaceUsers, custom: customRoles, slug: workspaces.slug, extra: extraOf })
    .from(workspaceUsers).innerJoin(workspaces, eq(workspaces.id, workspaceUsers.workspaceId))
    .leftJoin(customRoles, theirRole())
    .where(eq(workspaceUsers.id, user.id)).limit(1);
  return row ? permsOf(row.user, row.custom, [...row.extra, ...demoAllow(row)]) : { role: "viewer", roleName: "Viewer", deny: denied([]) };
}

/** The extra permissions of the workspace_users row in the same query. */
export const extraOf = sql<string[]>`ARRAY(SELECT g.permission FROM access_grants g WHERE g.workspace_user_id = ${workspaceUsers.id} AND g.ended_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now()))`;

/** An API key acts as its creator, so it gets the creator's live permissions. */
export const keyPerms = (key: { actorWorkspaceUserId: string; perms?: Perms }): Promise<Perms> => permsFor({ id: key.actorWorkspaceUserId, perms: key.perms });
