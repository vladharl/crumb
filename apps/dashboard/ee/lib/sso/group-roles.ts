import "server-only";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { db, customRoles, scimGroups, workspaceUsers } from "@crumb/db";
import { recordAudit } from "@/lib/audit";

// Licensed under the Business Source License 1.1 (see ee/LICENSE).
//
// SCIM group to role mapping. Each mapped group gives its members a role.
// A member in several mapped groups gets the strongest: a higher base role
// wins (admin, PM, support, then viewer), and at the same base a plain role beats
// a custom one. A member in no mapped group keeps the role they have. Owners
// and people whose role was changed in Crumb are left alone, and the last
// active admin is never moved off admin.

const RANK: Record<string, number> = { admin: 4, pm: 3, support: 2, viewer: 1 };

export type RoleChoice = { role: string; customRoleId: string | null; label: string };

// The winning role from a member's groups' role keys, or null for none.
export function pickRole(keys: string[], customs: Map<string, { baseRole: string; name: string }>): RoleChoice | null {
  let best: (RoleChoice & { score: number }) | null = null;
  for (const k of keys) {
    let c: RoleChoice | null = null;
    if (RANK[k]) c = { role: k, customRoleId: null, label: k };
    else if (k.startsWith("custom:")) {
      const cr = customs.get(k.slice(7));
      if (cr && RANK[cr.baseRole]) c = { role: cr.baseRole, customRoleId: k.slice(7), label: cr.name };
    }
    if (!c) continue;
    const score = RANK[c.role] * 2 + (c.customRoleId ? 0 : 1);
    if (!best || score > best.score) best = { ...c, score };
  }
  return best ? { role: best.role, customRoleId: best.customRoleId, label: best.label } : null;
}

// Apply the mapping to these members (all workspace members when omitted).
// Returns how many changed.
export async function applyGroupRoles(workspaceId: string, userIds?: string[]): Promise<number> {
  const groups = await db.select({ roleKey: scimGroups.roleKey, memberIds: scimGroups.memberIds })
    .from(scimGroups).where(eq(scimGroups.workspaceId, workspaceId));
  const mapped = groups.filter(g => g.roleKey);
  if (!mapped.length) return 0;
  const customs = new Map((await db.select().from(customRoles).where(eq(customRoles.workspaceId, workspaceId)))
    .map(r => [r.id, { baseRole: r.baseRole, name: r.name }]));
  const ids = userIds ?? [...new Set(mapped.flatMap(g => g.memberIds))];
  if (!ids.length) return 0;
  const users = await db.select().from(workspaceUsers)
    .where(and(eq(workspaceUsers.workspaceId, workspaceId), inArray(workspaceUsers.id, ids), isNull(workspaceUsers.deactivatedAt)));
  let changed = 0;
  for (const u of users) {
    if (u.isOwner || u.roleSetHere) continue;
    const pick = pickRole(mapped.filter(g => g.memberIds.includes(u.id)).map(g => g.roleKey!), customs);
    if (!pick || (pick.role === u.role && pick.customRoleId === (u.customRoleId ?? null))) continue;
    if (u.role === "admin" && pick.role !== "admin") {
      const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(workspaceUsers)
        .where(and(eq(workspaceUsers.workspaceId, workspaceId), eq(workspaceUsers.role, "admin"),
          isNull(workspaceUsers.deactivatedAt), ne(workspaceUsers.id, u.id)));
      if ((r?.n ?? 0) === 0) continue;
    }
    await db.update(workspaceUsers).set({ role: pick.role, customRoleId: pick.customRoleId }).where(eq(workspaceUsers.id, u.id));
    const from = u.customRoleId ? customs.get(u.customRoleId)?.name ?? u.role : u.role;
    await recordAudit(workspaceId, {
      action: "member.role_changed", actor: { type: "system", label: "SCIM group mapping" },
      target: { type: "member", id: u.id, label: `${u.name} <${u.email}>` }, meta: { from, to: pick.label, via: "scim" },
    });
    changed++;
  }
  return changed;
}
