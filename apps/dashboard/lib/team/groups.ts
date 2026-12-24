import "server-only";
import { and, eq, isNotNull } from "drizzle-orm";
import { customRoles, db, scimGroups } from "@crumb/db";

// Which identity provider group sets someone's role. In several, the strongest
// role wins, the same way the sync picks it.

const RANK: Record<string, number> = { admin: 4, pm: 3, support: 2, viewer: 1 };
type Group = { name: string; roleKey: string; memberIds: string[] };
export type Groups = { groups: Group[]; base: Map<string, string> };

export async function loadGroups(workspaceId: string): Promise<Groups> {
  const [rows, roles] = await Promise.all([
    db.select({ name: scimGroups.displayName, roleKey: scimGroups.roleKey, memberIds: scimGroups.memberIds }).from(scimGroups)
      .where(and(eq(scimGroups.workspaceId, workspaceId), isNotNull(scimGroups.roleKey))),
    db.select({ id: customRoles.id, baseRole: customRoles.baseRole }).from(customRoles).where(eq(customRoles.workspaceId, workspaceId)),
  ]);
  return { groups: rows.map((g) => ({ ...g, roleKey: g.roleKey! })), base: new Map(roles.map((r) => [`custom:${r.id}`, r.baseRole])) };
}

export function groupOf(g: Groups, id: string): Group | null {
  const score = (k: string) => (RANK[k] ?? 0) * 2 + (RANK[k] ? 1 : 0) || (RANK[g.base.get(k) ?? ""] ?? 0) * 2;
  const mine = g.groups.filter((x) => x.memberIds.includes(id) && score(x.roleKey) > 0);
  return mine.sort((a, b) => score(b.roleKey) - score(a.roleKey))[0] ?? null;
}

export const groupFor = async (workspaceId: string, id: string) => groupOf(await loadGroups(workspaceId), id);
