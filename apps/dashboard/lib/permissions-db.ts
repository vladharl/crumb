import "server-only";
import { and, eq } from "drizzle-orm";
import { db, customRoles, type WorkspaceUser } from "@crumb/db";
import type { ResolvedApiKey } from "./api-keys";
import { isBaseRole, isPermission, type Perms, type Permission } from "./permissions";

// Permission lookups with no request context, for API keys and route
// handlers. lib/permissions-server adds the signed-in teammate's helpers.

/** A teammate's permissions: the built-in role, narrowed by their custom role. */
export async function permsFor(user: Pick<WorkspaceUser, "role" | "customRoleId" | "workspaceId">): Promise<Perms> {
  const role = isBaseRole(user.role) ? user.role : "viewer";
  const builtIn: Perms = { role, roleName: role === "pm" ? "PM" : role[0]!.toUpperCase() + role.slice(1), deny: new Set() };
  if (!user.customRoleId) return builtIn;
  const [r] = await db.select().from(customRoles)
    .where(and(eq(customRoles.id, user.customRoleId), eq(customRoles.workspaceId, user.workspaceId))).limit(1);
  if (!r) return builtIn;
  return { role, roleName: r.name, deny: new Set(r.deny.filter(isPermission) as Permission[]) };
}

/** An API key acts as its creator, so it gets the creator's live permissions. */
export function keyPerms(key: Pick<ResolvedApiKey, "role" | "customRoleId" | "workspaceId">): Promise<Perms> {
  return permsFor({ role: key.role, customRoleId: key.customRoleId, workspaceId: key.workspaceId });
}
