"use server";

import { revalidatePath } from "next/cache";
import { and, eq, sql } from "drizzle-orm";
import { db, customRoles, workspaceUsers } from "@crumb/db";
import { requireSession } from "@/lib/auth";
import { auditAs } from "@/lib/audit-server";
import { GRANT_ERROR, isBaseRole, isPermission, mayGrant } from "@/lib/permissions";
import { permsFor } from "@/lib/permissions-db";

export type RoleResult = { ok: true } | { ok: false; error: string };
type RoleInput = { name: string; baseRole: string; deny: string[] };

const MAX_ROLES = 30;

async function admin() {
  const s = await requireSession();
  if (s.user.role !== "admin") throw Object.assign(new Error("forbidden"), { code: "forbidden" });
  return s;
}

function clean(input: RoleInput): { name: string; baseRole: string; deny: string[] } | string {
  const name = String(input.name ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!name) return "Give the role a name.";
  if (["admin", "pm", "viewer"].includes(name.toLowerCase())) return "That name is taken by a built-in role.";
  if (!isBaseRole(input.baseRole)) return "Pick what the role starts from.";
  return { name, baseRole: input.baseRole, deny: [...new Set((input.deny ?? []).filter(isPermission))] };
}

export async function createRole(input: RoleInput): Promise<RoleResult> {
  let s; try { s = await admin(); } catch { return { ok: false, error: "Only admins can manage roles." }; }
  const c = clean(input);
  if (typeof c === "string") return { ok: false, error: c };
  if (!mayGrant(await permsFor(s.user), c.deny)) return { ok: false, error: GRANT_ERROR };
  const existing = await db.select({ name: customRoles.name }).from(customRoles).where(eq(customRoles.workspaceId, s.workspace.id));
  if (existing.length >= MAX_ROLES) return { ok: false, error: `Up to ${MAX_ROLES} roles.` };
  if (existing.some((e) => e.name.toLowerCase() === c.name.toLowerCase())) return { ok: false, error: "A role with that name exists." };
  const [r] = await db.insert(customRoles).values({ workspaceId: s.workspace.id, ...c }).returning({ id: customRoles.id });
  await auditAs(s.workspace.id, s.user, { action: "role.created", target: { type: "role", id: r!.id, label: c.name }, meta: { base: c.baseRole, deny: c.deny } });
  revalidatePath("/settings/team");
  return { ok: true };
}

export async function updateRole(id: string, input: RoleInput): Promise<RoleResult> {
  let s; try { s = await admin(); } catch { return { ok: false, error: "Only admins can manage roles." }; }
  const c = clean(input);
  if (typeof c === "string") return { ok: false, error: c };
  if (s.user.customRoleId === id) return { ok: false, error: "You can't change your own role." };
  if (!mayGrant(await permsFor(s.user), c.deny)) return { ok: false, error: GRANT_ERROR };
  const [old] = await db.select().from(customRoles).where(and(eq(customRoles.workspaceId, s.workspace.id), eq(customRoles.id, id))).limit(1);
  if (!old) return { ok: false, error: "That role is gone." };
  const clash = await db.select({ id: customRoles.id }).from(customRoles)
    .where(and(eq(customRoles.workspaceId, s.workspace.id), sql`lower(${customRoles.name}) = ${c.name.toLowerCase()}`));
  if (clash.some((x) => x.id !== id)) return { ok: false, error: "A role with that name exists." };
  // Moving a role off Admin must not leave the workspace without an admin.
  if (old.baseRole === "admin" && c.baseRole !== "admin") {
    const admins = await db.select({ id: workspaceUsers.id, customRoleId: workspaceUsers.customRoleId }).from(workspaceUsers)
      .where(and(eq(workspaceUsers.workspaceId, s.workspace.id), eq(workspaceUsers.role, "admin")));
    if (admins.every((a) => a.customRoleId === id)) return { ok: false, error: "The workspace must keep at least one admin." };
  }
  await db.transaction(async (tx) => {
    await tx.update(customRoles).set(c).where(eq(customRoles.id, id));
    // Members follow their role's base.
    await tx.update(workspaceUsers).set({ role: c.baseRole }).where(and(eq(workspaceUsers.workspaceId, s.workspace.id), eq(workspaceUsers.customRoleId, id)));
  });
  await auditAs(s.workspace.id, s.user, { action: "role.updated", target: { type: "role", id, label: c.name }, meta: { from: { name: old.name, base: old.baseRole, deny: old.deny }, to: { name: c.name, base: c.baseRole, deny: c.deny } } });
  revalidatePath("/settings/team");
  return { ok: true };
}

/** Members on the role keep its base role, with nothing taken away. */
export async function deleteRole(id: string): Promise<RoleResult> {
  let s; try { s = await admin(); } catch { return { ok: false, error: "Only admins can manage roles." }; }
  // Its members fall back to the base role, which has no limits.
  if (s.user.customRoleId === id) return { ok: false, error: "You can't change your own role." };
  if (!mayGrant(await permsFor(s.user), [])) return { ok: false, error: GRANT_ERROR };
  const gone = await db.delete(customRoles).where(and(eq(customRoles.workspaceId, s.workspace.id), eq(customRoles.id, id))).returning({ name: customRoles.name });
  if (gone[0]) await auditAs(s.workspace.id, s.user, { action: "role.deleted", target: { type: "role", id, label: gone[0].name } });
  revalidatePath("/settings/team");
  return { ok: true };
}
