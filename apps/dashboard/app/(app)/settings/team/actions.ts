"use server";

import { auditAs } from "@/lib/audit-server";
import { headers } from "next/headers";
import { randomBytes } from "node:crypto";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { auditEvents, db, customRoles, magicTokens, sessions, workspaceUsers, type WorkspaceUser } from "@crumb/db";
import { requireSession } from "@/lib/auth";
import { sendInvite } from "@/lib/email";
import { originFromHeaders } from "@/lib/origin";
import { GRANT_ERROR, mayGrant } from "@/lib/permissions";
import { permsFor } from "@/lib/permissions-db";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INVITE_TTL_DAYS = 7;
const VALID_ROLES = new Set(["admin", "pm", "viewer"]);

export type InviteResult =
  // `emailed`: a real provider took the invite email (not a printed one).
  | { ok: true; link: string; email: string; emailed: boolean }
  | { ok: false; error: string };

// Whether this person has ever used their account. An invite link signs in
// whoever holds it, so it is only for people who haven't.
async function hasJoined(u: WorkspaceUser): Promise<boolean> {
  if (u.guideCompletedAt || u.notificationsLastReadAt) return true;
  const [[s], [t], [e]] = await Promise.all([
    db.select({ id: sessions.id }).from(sessions).where(eq(sessions.workspaceUserId, u.id)).limit(1),
    db.select({ id: magicTokens.id }).from(magicTokens).where(and(eq(magicTokens.workspaceUserId, u.id), isNotNull(magicTokens.consumedAt))).limit(1),
    db.select({ id: auditEvents.id }).from(auditEvents).where(and(eq(auditEvents.workspaceId, u.workspaceId), eq(auditEvents.actorId, u.id))).limit(1),
  ]);
  return !!(s || t || e);
}

export async function inviteTeammate(formData: FormData): Promise<InviteResult> {
  const { workspace, user: me } = await requireSession();
  if (me.role !== "admin") return { ok: false, error: "Only admins can invite teammates." };

  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const name  = String(formData.get("name") ?? "").trim();
  const role  = String(formData.get("role") ?? "pm");

  if (!EMAIL_RE.test(email)) return { ok: false, error: "Enter a valid email." };
  if (!name)                 return { ok: false, error: "Name is required." };
  if (!VALID_ROLES.has(role)) return { ok: false, error: "Pick a valid role." };

  const origin = originFromHeaders(headers());
  if (!origin) return { ok: false, error: "Could not determine host." };

  // Avoid creating a duplicate user when the email already exists in the workspace.
  const [existing] = await db
    .select()
    .from(workspaceUsers)
    .where(and(eq(workspaceUsers.workspaceId, workspace.id), eq(workspaceUsers.email, email)))
    .limit(1);

  if (existing && await hasJoined(existing)) return { ok: false, error: "They are already on the team." };
  if (!mayGrant(await permsFor(me), existing ? (await permsFor(existing)).deny : [])) return { ok: false, error: GRANT_ERROR };

  let invitee = existing;
  if (!invitee) {
    // Flat per-workspace pricing: every plan (free and paid) allows unlimited
    // editors, so there's no seat cap to enforce here — invite freely.
    const initials = name.split(/\s+/).filter(Boolean).slice(0, 2)
      .map(s => s[0]?.toUpperCase() ?? "").join("") || "?";
    const inserted = await db.insert(workspaceUsers).values({
      workspaceId: workspace.id,
      email,
      name,
      role,
      initials: initials.slice(0, 4),
    }).returning();
    invitee = inserted[0]!;
  }

  // Clear any prior pending tokens for this user so the new link is the live one.
  await db
    .delete(magicTokens)
    .where(and(eq(magicTokens.workspaceUserId, invitee.id), isNull(magicTokens.consumedAt)));

  const token = randomBytes(24).toString("base64url");
  await db.insert(magicTokens).values({
    workspaceId: workspace.id,
    workspaceUserId: invitee.id,
    token,
    expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000),
  });

  const link = `${origin}/login/verify?token=${encodeURIComponent(token)}`;

  // Email it too, when email is set up. Either way the admin gets the link to
  // copy, and the form says whether it was emailed.
  const emailed = await sendInvite({ to: email, link, ttlMinutes: INVITE_TTL_DAYS * 24 * 60, workspaceName: workspace.name, inviterName: me.name });
  await auditAs(workspace.id, me, { action: "member.invited", target: { type: "member", id: invitee.id, label: `${invitee.name} <${email}>` }, meta: { role: invitee.role } });

  return { ok: true, link, email, emailed };
}

export async function resendInvite(workspaceUserId: string): Promise<InviteResult> {
  const { workspace, user: me } = await requireSession();
  if (me.role !== "admin") return { ok: false, error: "Only admins can resend invites." };

  const [u] = await db
    .select()
    .from(workspaceUsers)
    .where(and(eq(workspaceUsers.workspaceId, workspace.id), eq(workspaceUsers.id, workspaceUserId)))
    .limit(1);
  if (!u) return { ok: false, error: "User not found." };
  if (await hasJoined(u)) return { ok: false, error: "They are already on the team." };
  if (!mayGrant(await permsFor(me), (await permsFor(u)).deny)) return { ok: false, error: GRANT_ERROR };

  const origin = originFromHeaders(headers());
  if (!origin) return { ok: false, error: "Could not determine host." };

  await db
    .delete(magicTokens)
    .where(and(eq(magicTokens.workspaceUserId, u.id), isNull(magicTokens.consumedAt)));

  const token = randomBytes(24).toString("base64url");
  await db.insert(magicTokens).values({
    workspaceId: workspace.id,
    workspaceUserId: u.id,
    token,
    expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000),
  });

  const link = `${origin}/login/verify?token=${encodeURIComponent(token)}`;
  const emailed = await sendInvite({ to: u.email, link, ttlMinutes: INVITE_TTL_DAYS * 24 * 60, workspaceName: workspace.name, inviterName: me.name });

  await auditAs(workspace.id, me, { action: "member.invited", target: { type: "member", id: u.id, label: `${u.name} <${u.email}>` }, meta: { role: u.role, resent: true } });

  return { ok: true, link, email: u.email, emailed };
}

export type MutationResult = { ok: true } | { ok: false; error: string };

// `role` is a built-in role ("admin", "pm", "viewer") or "custom:<id>". A
// custom role sets the built-in role to its base, so every check that reads
// workspace_users.role follows it.
export async function changeRole(workspaceUserId: string, choice: string): Promise<MutationResult> {
  const { workspace, user: me } = await requireSession();
  if (me.role !== "admin") return { ok: false, error: "Only admins can change roles." };
  let role = choice;
  let customRoleId: string | null = null;
  let customName: string | null = null;
  let deny: string[] = [];
  if (choice.startsWith("custom:")) {
    const [cr] = await db.select().from(customRoles)
      .where(and(eq(customRoles.workspaceId, workspace.id), eq(customRoles.id, choice.slice(7)))).limit(1);
    if (!cr) return { ok: false, error: "That role is gone." };
    role = cr.baseRole; customRoleId = cr.id; customName = cr.name; deny = cr.deny;
  }
  if (!VALID_ROLES.has(role)) return { ok: false, error: "Pick a valid role." };
  if (workspaceUserId === me.id) return { ok: false, error: "You can't change your own role." };

  const [target] = await db
    .select({ id: workspaceUsers.id, role: workspaceUsers.role, name: workspaceUsers.name, email: workspaceUsers.email, customRoleId: workspaceUsers.customRoleId })
    .from(workspaceUsers)
    .where(and(eq(workspaceUsers.workspaceId, workspace.id), eq(workspaceUsers.id, workspaceUserId)))
    .limit(1);
  if (!target) return { ok: false, error: "User not found." };

  if (!mayGrant(await permsFor(me), deny, (await permsFor({ ...target, workspaceId: workspace.id })).deny)) return { ok: false, error: GRANT_ERROR };

  // Don't allow demoting the last admin — at least one admin must remain.
  if (target.role === "admin" && role !== "admin") {
    const admins = await db
      .select({ id: workspaceUsers.id })
      .from(workspaceUsers)
      .where(and(eq(workspaceUsers.workspaceId, workspace.id), eq(workspaceUsers.role, "admin")));
    if (admins.length <= 1) return { ok: false, error: "Workspace must keep at least one admin." };
  }

  await db
    .update(workspaceUsers)
    .set({ role, customRoleId })
    .where(and(eq(workspaceUsers.workspaceId, workspace.id), eq(workspaceUsers.id, workspaceUserId)));
  if (target.role !== role || target.customRoleId !== customRoleId) {
    const from = target.customRoleId
      ? (await db.select({ name: customRoles.name }).from(customRoles).where(eq(customRoles.id, target.customRoleId)).limit(1))[0]?.name ?? target.role
      : target.role;
    await auditAs(workspace.id, me, { action: "member.role_changed", target: { type: "member", id: target.id, label: `${target.name} <${target.email}>` }, meta: { from, to: customName ?? role } });
  }

  return { ok: true };
}

export async function removeMember(workspaceUserId: string): Promise<MutationResult> {
  const { workspace, user: me } = await requireSession();
  if (me.role !== "admin") return { ok: false, error: "Only admins can remove teammates." };
  if (workspaceUserId === me.id) return { ok: false, error: "You can't remove yourself." };

  const [target] = await db
    .select({ id: workspaceUsers.id, role: workspaceUsers.role, name: workspaceUsers.name, email: workspaceUsers.email })
    .from(workspaceUsers)
    .where(and(eq(workspaceUsers.workspaceId, workspace.id), eq(workspaceUsers.id, workspaceUserId)))
    .limit(1);
  if (!target) return { ok: false, error: "User not found." };

  if (target.role === "admin") {
    const admins = await db
      .select({ id: workspaceUsers.id })
      .from(workspaceUsers)
      .where(and(eq(workspaceUsers.workspaceId, workspace.id), eq(workspaceUsers.role, "admin")));
    if (admins.length <= 1) return { ok: false, error: "Workspace must keep at least one admin." };
  }

  // Drop pending invites for this user — keep historical sessions/replies; items
  // remain assigned (the assignee column simply renders as orphaned initials).
  await db
    .delete(magicTokens)
    .where(and(eq(magicTokens.workspaceUserId, workspaceUserId)));

  await db
    .delete(workspaceUsers)
    .where(and(eq(workspaceUsers.workspaceId, workspace.id), eq(workspaceUsers.id, workspaceUserId)));
  await auditAs(workspace.id, me, { action: "member.removed", target: { type: "member", id: target.id, label: `${target.name} <${target.email}>` }, meta: { role: target.role } });

  return { ok: true };
}
