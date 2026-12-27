import "server-only";
import { dropOwnViews } from "@/lib/views/db";
import { randomBytes } from "node:crypto";
import { and, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";
import {
  accessGrants, accessRequests, auditEvents, customRoles, db, items, magicTokens, scimGroups, sessions, workspaceUsers,
  type WorkspaceUser,
} from "@crumb/db";
import { CLOSED_STATUSES } from "@crumb/ui";
import { auditAs } from "@/lib/audit-server";
import type { Session } from "@/lib/auth";
import { sendInvite } from "@/lib/email";
import {
  ALL, builtInAllow, can, customAllow, denied, GRANT_ERROR, isBuiltIn, isPermission, may, mayGrant, roleLabel,
  type Permission,
} from "@/lib/permissions";
import { hasAccess, liveGrant, permsFor } from "@/lib/permissions-db";
import { groupFor } from "./groups";
import { dropDecision } from "./review";
import { lengthDays } from "./types";
import { firstLetter } from "@/lib/cut";

// Everything that changes who may do what. The rules that hold for all of it:
// it takes "Manage team and roles", nobody changes their own access, nobody
// gives access they lack, only an owner makes, changes or removes an owner,
// and one owner always stays. The settings page only calls these.

export type Result = { ok: true } | { ok: false; error: string };
export type InviteResult =
  // `emailed`: a real provider took the invite email (not a printed one).
  | { ok: true; id: string; link: string; email: string; emailed: boolean }
  | { ok: false; error: string };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INVITE_TTL_DAYS = 7;
const MAX_ROLES = 30;
export const NOT_ALLOWED = "Your role can't change the team.";
export const OWN_ACCESS = "You can't change your own access.";
const OWNERS_ONLY = "Only an owner can change an owner.";
const LAST_OWNER = "The workspace must keep at least one owner.";
const GONE = "That person is no longer on the team.";

const no = (error: string) => ({ ok: false as const, error });
const who = (u: Pick<WorkspaceUser, "id" | "name" | "email">) => ({ type: "member", id: u.id, label: `${u.name} <${u.email}>` });
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** One team change at a time in a workspace, so two owners can't remove each other. */
export const inTeam = <T>(workspaceId: string, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"team:" + workspaceId}, 0))`);
    return fn(tx);
  });

export async function member(workspaceId: string, id: string): Promise<WorkspaceUser | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [u] = await db.select().from(workspaceUsers).where(and(eq(workspaceUsers.workspaceId, workspaceId), eq(workspaceUsers.id, id))).limit(1);
  return u ?? null;
}

/** Whether someone else is an owner whose access still works, with no end date coming. */
async function otherOwner(tx: Tx, workspaceId: string, id: string): Promise<boolean> {
  const [o] = await tx.select({ id: workspaceUsers.id }).from(workspaceUsers)
    .where(and(eq(workspaceUsers.workspaceId, workspaceId), eq(workspaceUsers.isOwner, true), ne(workspaceUsers.id, id), isNull(workspaceUsers.accessEndsAt), hasAccess())).limit(1);
  return !!o;
}

type Target = { role: string; isOwner: boolean; customRoleId: string | null; name: string; allow: readonly Permission[] };

/** What a role key stands for: a built-in name or "custom:<id>". */
export async function readRole(workspaceId: string, key: string): Promise<Target | null> {
  if (key === "owner") return { role: "admin", isOwner: true, customRoleId: null, name: "Owner", allow: ALL };
  const own = await db.select().from(customRoles).where(eq(customRoles.workspaceId, workspaceId));
  if (key.startsWith("custom:")) {
    const r = own.find((x) => x.id === key.slice(7) && !x.builtIn);
    return r ? { role: r.baseRole, isOwner: false, customRoleId: r.id, name: r.name, allow: customAllow(r) } : null;
  }
  if (!isBuiltIn(key)) return null;
  const r = own.find((x) => x.builtIn === key);
  return { role: key, isOwner: false, customRoleId: null, name: roleLabel(key), allow: r ? customAllow(r) : builtInAllow(key) };
}

/** Whether `s` may touch `u` at all. */
function guard(s: Session, u: WorkspaceUser | null): string | null {
  if (!may(s.user, "team.manage")) return NOT_ALLOWED;
  if (!u) return GONE;
  if (u.id === s.user.id) return OWN_ACCESS;
  if (u.isOwner && !s.user.isOwner) return OWNERS_ONLY;
  return null;
}

/** The end of a picked day, or null for none. Undefined: not a day in the future. */
export function endOfDay(day: string | null | undefined): Date | null | undefined {
  if (!day) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const d = new Date(`${day}T23:59:59.000Z`);
  return Number.isNaN(d.getTime()) || d <= new Date() ? undefined : d;
}

// ─── invites ─────────────────────────────────────────────────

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

async function sendLink(s: Session, u: WorkspaceUser, origin: string, meta: Record<string, unknown>): Promise<InviteResult> {
  // Clear any earlier link, so the new one is the live one.
  await db.delete(magicTokens).where(and(eq(magicTokens.workspaceUserId, u.id), isNull(magicTokens.consumedAt)));
  const token = randomBytes(24).toString("base64url");
  await db.insert(magicTokens).values({
    workspaceId: s.workspace.id, workspaceUserId: u.id, token,
    expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000),
  });
  const link = `${origin}/login/verify?token=${encodeURIComponent(token)}`;
  // Email it too, when email is set up. Either way the inviter gets the link
  // to copy, and the form says whether it was emailed.
  const emailed = await sendInvite({ to: u.email, link, ttlMinutes: INVITE_TTL_DAYS * 24 * 60, workspaceName: s.workspace.name, inviterName: s.user.name });
  await auditAs(s.workspace.id, s.user, { action: "member.invited", target: who(u), meta });
  return { ok: true, id: u.id, link, email: u.email, emailed };
}

export async function invite(s: Session, input: { email: string; name: string; role: string; ends?: string | null }, origin: string | null): Promise<InviteResult> {
  if (!may(s.user, "team.manage")) return no(NOT_ALLOWED);
  const email = String(input.email ?? "").trim().toLowerCase();
  const name = String(input.name ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!EMAIL_RE.test(email)) return no("Enter a valid email.");
  if (!name) return no("Enter their name.");
  if (!origin) return no("Could not determine host.");
  const role = await readRole(s.workspace.id, String(input.role ?? "viewer"));
  if (!role) return no("That role is gone.");
  if (role.isOwner && !s.user.isOwner) return no("Only an owner can add an owner.");
  if (!mayGrant(s.user.perms, denied(role.allow))) return no(GRANT_ERROR);
  const ends = endOfDay(input.ends);
  if (ends === undefined) return no("Pick a day after today.");
  if (ends && role.isOwner) return no("An owner's access has no end date.");

  const [old] = await db.select().from(workspaceUsers)
    .where(and(eq(workspaceUsers.workspaceId, s.workspace.id), eq(workspaceUsers.email, email))).limit(1);
  if (old && (old.deactivatedAt || await hasJoined(old))) return no("They are already on the team.");
  if (old) {
    const g = guard(s, old);
    if (g) return no(g);
  }
  const access = { name, role: role.role, isOwner: role.isOwner, customRoleId: role.customRoleId, accessEndsAt: ends };
  const initials = name.split(" ").slice(0, 2).map((w) => firstLetter(w)).join("").slice(0, 4) || "?";
  const [u] = old
    ? await db.update(workspaceUsers).set(access).where(eq(workspaceUsers.id, old.id)).returning()
    : await db.insert(workspaceUsers).values({ workspaceId: s.workspace.id, email, initials, ...access }).onConflictDoNothing().returning();
  // The same invite, sent twice at once: the other one wrote the row and mails the link.
  if (!u) return no("They were just invited.");
  return sendLink(s, u, origin, { role: role.name, ...(ends ? { until: ends.toISOString() } : {}) });
}

export async function resend(s: Session, id: string, origin: string | null): Promise<InviteResult> {
  const u = await member(s.workspace.id, id);
  const g = guard(s, u);
  if (g || !u) return no(g ?? GONE);
  if (u.deactivatedAt || await hasJoined(u)) return no("They are already on the team.");
  const perms = await permsFor({ id: u.id });
  // The link signs in as them, so it takes everything they can do.
  if (!mayGrant(s.user.perms, perms.deny)) return no(GRANT_ERROR);
  if (!origin) return no("Could not determine host.");
  return sendLink(s, u, origin, { role: perms.roleName, resent: true });
}

// ─── one person ──────────────────────────────────────────────

/** `takeBack`: extra access this change ends, when it comes with one. */
export async function changeRole(s: Session, id: string, key: string, takeBack = false): Promise<Result> {
  const u = await member(s.workspace.id, id);
  const g = guard(s, u);
  if (g || !u) return no(g ?? GONE);
  const next = await readRole(s.workspace.id, key);
  if (!next) return no("That role is gone.");
  if (next.isOwner && !s.user.isOwner) return no("Only an owner can add an owner.");
  if (next.isOwner && u.accessEndsAt) return no("Take their end date away first. An owner's access has no end date.");
  const now = await permsFor({ id: u.id });
  if (!mayGrant(s.user.perms, denied(next.allow), now.deny)) return no(GRANT_ERROR);
  if (now.role === "owner" ? next.isOwner : !next.isOwner && u.role === next.role && u.customRoleId === next.customRoleId) return { ok: true };

  const group = await groupFor(s.workspace.id, u.id);
  const kept = await inTeam(s.workspace.id, async (tx) => {
    if (u.isOwner && !(await otherOwner(tx, s.workspace.id, u.id))) return false;
    await tx.update(workspaceUsers)
      .set({ role: next.role, isOwner: next.isOwner, customRoleId: next.customRoleId, roleSetHere: !!group })
      .where(eq(workspaceUsers.id, u.id));
    if (takeBack) await tx.update(accessGrants).set({ endedAt: new Date() }).where(and(eq(accessGrants.workspaceUserId, u.id), isNull(accessGrants.endedAt)));
    return true;
  });
  if (!kept) return no(LAST_OWNER);
  await dropDecision(s.workspace.id, [u.id]);
  await auditAs(s.workspace.id, s.user, { action: "member.role_changed", target: who(u), meta: { from: now.roleName, to: next.name, ...(takeBack ? { extra_ended: true } : {}) } });
  return { ok: true };
}

/** Lets the identity provider's group set the role again. */
export async function giveBack(s: Session, id: string): Promise<Result> {
  const u = await member(s.workspace.id, id);
  const g = guard(s, u);
  if (g || !u) return no(g ?? GONE);
  const group = await groupFor(s.workspace.id, u.id);
  if (!u.roleSetHere || !group) return no("No group sets a role for them.");
  const next = await readRole(s.workspace.id, group.roleKey);
  if (!next) return no("That role is gone.");
  const now = await permsFor({ id: u.id });
  if (!mayGrant(s.user.perms, denied(next.allow), now.deny)) return no(GRANT_ERROR);
  const kept = await inTeam(s.workspace.id, async (tx) => {
    if (u.isOwner && !(await otherOwner(tx, s.workspace.id, u.id))) return false;
    await tx.update(workspaceUsers).set({ role: next.role, isOwner: false, customRoleId: next.customRoleId, roleSetHere: false }).where(eq(workspaceUsers.id, u.id));
    return true;
  });
  if (!kept) return no(LAST_OWNER);
  await dropDecision(s.workspace.id, [u.id]);
  await auditAs(s.workspace.id, s.user, { action: "member.role_given_back", target: who(u), meta: { from: now.roleName, to: next.name, group: group.name } });
  return { ok: true };
}

export async function setEnd(s: Session, id: string, day: string | null): Promise<Result> {
  const u = await member(s.workspace.id, id);
  const g = guard(s, u);
  if (g || !u) return no(g ?? GONE);
  const ends = endOfDay(day);
  if (ends === undefined) return no("Pick a day after today.");
  if (ends && u.isOwner) return no("An owner's access has no end date.");
  // A later end gives access again, so it takes everything they can do.
  if ((!ends || (u.accessEndsAt && ends > u.accessEndsAt)) && !mayGrant(s.user.perms, (await permsFor({ id: u.id })).deny)) return no(GRANT_ERROR);
  await db.update(workspaceUsers).set({ accessEndsAt: ends }).where(eq(workspaceUsers.id, u.id));
  await dropDecision(s.workspace.id, [u.id]);
  await auditAs(s.workspace.id, s.user, { action: "member.end_date_changed", target: who(u), meta: { until: ends?.toISOString() ?? null } });
  return { ok: true };
}

/** `to`: who gets their open requests. Null leaves them with nobody. */
export async function remove(s: Session, id: string, to: string | null): Promise<Result> {
  const u = await member(s.workspace.id, id);
  const g = guard(s, u);
  if (g || !u) return no(g ?? GONE);
  const heir = to ? await member(s.workspace.id, to) : null;
  if (to && (!heir || heir.id === u.id || heir.deactivatedAt || !can(await permsFor({ id: heir.id }), "requests.edit"))) return no("Pick someone who can edit requests.");
  const perms = await permsFor({ id: u.id });
  const done = await inTeam(s.workspace.id, async (tx) => {
    if (u.isOwner && !(await otherOwner(tx, s.workspace.id, u.id))) return false;
    if (heir) {
      await tx.update(items).set({ assigneeId: heir.id })
        .where(and(eq(items.workspaceId, s.workspace.id), eq(items.assigneeId, u.id), sql`${items.status} NOT IN ${[...CLOSED_STATUSES]}`));
    }
    await dropOwnViews(tx, u.id);
    // Their sessions, links, API keys and connected apps go with the row.
    await tx.delete(workspaceUsers).where(eq(workspaceUsers.id, u.id));
    return true;
  });
  if (!done) return no(LAST_OWNER);
  await dropDecision(s.workspace.id, [u.id]);
  await auditAs(s.workspace.id, s.user, { action: "member.removed", target: who(u), meta: { role: perms.roleName, ...(heir ? { requests_to: heir.name } : {}) } });
  return { ok: true };
}

// ─── extra access ────────────────────────────────────────────

const until = (days: number | null) => (days ? new Date(Date.now() + days * 86_400_000) : null);

async function addGrant(s: Session, u: WorkspaceUser, perm: Permission, days: number | null, meta: Record<string, unknown> = {}): Promise<void> {
  const expiresAt = until(days);
  await db.transaction(async (tx) => {
    // One that ran out still holds the "one per permission" slot.
    await tx.update(accessGrants).set({ endedAt: sql`coalesce(${accessGrants.expiresAt}, now())` })
      .where(and(eq(accessGrants.workspaceUserId, u.id), eq(accessGrants.permission, perm), isNull(accessGrants.endedAt)));
    await tx.insert(accessGrants).values({ workspaceId: s.workspace.id, workspaceUserId: u.id, permission: perm, grantedByName: s.user.name, expiresAt });
  });
  await dropDecision(s.workspace.id, [u.id]);
  await auditAs(s.workspace.id, s.user, { action: "access.granted", target: who(u), meta: { permission: perm, until: expiresAt?.toISOString() ?? null, ...meta } });
}

export async function giveExtra(s: Session, id: string, perm: string, length: string): Promise<Result> {
  const u = await member(s.workspace.id, id);
  const g = guard(s, u);
  if (g || !u) return no(g ?? GONE);
  if (!isPermission(perm)) return no("Pick what to give.");
  if (!can(s.user.perms, perm)) return no(GRANT_ERROR);
  if (can(await permsFor({ id: u.id }), perm)) return no("They already have it.");
  await addGrant(s, u, perm, lengthDays(length));
  await db.update(accessRequests).set({ status: "approved", decidedByName: s.user.name, decidedAt: new Date() })
    .where(and(eq(accessRequests.workspaceUserId, u.id), eq(accessRequests.permission, perm), eq(accessRequests.status, "open")));
  return { ok: true };
}

export async function takeExtra(s: Session, id: string, perm: string): Promise<Result> {
  const u = await member(s.workspace.id, id);
  const g = guard(s, u);
  if (g || !u) return no(g ?? GONE);
  const gone = await db.update(accessGrants).set({ endedAt: new Date() })
    .where(and(eq(accessGrants.workspaceUserId, u.id), eq(accessGrants.permission, perm), liveGrant())).returning({ id: accessGrants.id });
  if (gone.length) {
    await dropDecision(s.workspace.id, [u.id]);
    await auditAs(s.workspace.id, s.user, { action: "access.ended", target: who(u), meta: { permission: perm } });
  }
  return { ok: true };
}

// ─── asking for access ───────────────────────────────────────

export async function askFor(s: Session, perm: string, length: string, why: string): Promise<Result> {
  if (!isPermission(perm)) return no("Pick what to ask for.");
  if (can(s.user.perms, perm)) return no("You already have it.");
  const text = String(why ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (!text) return no("Say what you need it for.");
  const [r] = await db.insert(accessRequests)
    .values({ workspaceId: s.workspace.id, workspaceUserId: s.user.id, permission: perm, days: lengthDays(length), why: text })
    .onConflictDoNothing().returning({ id: accessRequests.id });
  if (r) await auditAs(s.workspace.id, s.user, { action: "access.requested", target: who(s.user), meta: { permission: perm, why: text } });
  return { ok: true };
}

export async function decideRequest(s: Session, requestId: string, yes: boolean): Promise<Result> {
  if (!may(s.user, "team.manage")) return no(NOT_ALLOWED);
  const [r] = /^[0-9a-f-]{36}$/i.test(requestId)
    ? await db.select().from(accessRequests).where(and(eq(accessRequests.workspaceId, s.workspace.id), eq(accessRequests.id, requestId))).limit(1) : [];
  if (!r || r.status !== "open") return no("Someone already answered this.");
  const u = await member(s.workspace.id, r.workspaceUserId);
  const g = guard(s, u);
  if (g || !u) return no(g ?? GONE);
  if (yes && (!isPermission(r.permission) || !can(s.user.perms, r.permission))) return no(GRANT_ERROR);
  // Only one answer counts.
  const [mine] = await db.update(accessRequests).set({ status: yes ? "approved" : "declined", decidedByName: s.user.name, decidedAt: new Date() })
    .where(and(eq(accessRequests.id, r.id), eq(accessRequests.status, "open"))).returning({ id: accessRequests.id });
  if (!mine) return no("Someone already answered this.");
  if (!yes) await auditAs(s.workspace.id, s.user, { action: "access.declined", target: who(u), meta: { permission: r.permission } });
  else if (!can(await permsFor({ id: u.id }), r.permission as Permission)) await addGrant(s, u, r.permission as Permission, r.days, { asked: true });
  return { ok: true };
}

// ─── roles ───────────────────────────────────────────────────

/** The built-in role closest to a custom one, for the few places that still read `role`. */
export const nearest = (allow: readonly Permission[]) =>
  allow.includes("team.manage") || allow.includes("security.manage") ? "admin"
    : allow.includes("roadmap.edit") || allow.includes("customers.edit") ? "pm"
      : allow.includes("requests.edit") ? "support" : "viewer";

const permsIn = (list: unknown): Permission[] => ALL.filter((p) => Array.isArray(list) && list.includes(p));

export async function addRole(s: Session, input: { name: string; allow: string[] }): Promise<{ ok: true; key: string } | { ok: false; error: string }> {
  if (!may(s.user, "team.manage")) return no(NOT_ALLOWED);
  const name = String(input.name ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!name) return no("Give the role a name.");
  if (["owner", "admin", "pm", "support", "viewer"].includes(name.toLowerCase())) return no("A role with that name exists.");
  const allow = permsIn(input.allow);
  if (!mayGrant(s.user.perms, denied(allow))) return no(GRANT_ERROR);
  const own = (await db.select().from(customRoles).where(eq(customRoles.workspaceId, s.workspace.id))).filter((r) => !r.builtIn);
  if (own.length >= MAX_ROLES) return no(`Up to ${MAX_ROLES} roles.`);
  if (own.some((r) => r.name.toLowerCase() === name.toLowerCase())) return no("A role with that name exists.");
  const [r] = await db.insert(customRoles).values({ workspaceId: s.workspace.id, name, baseRole: nearest(allow), allow }).returning({ id: customRoles.id });
  await auditAs(s.workspace.id, s.user, { action: "role.created", target: { type: "role", id: r!.id, label: name }, meta: { allow } });
  return { ok: true, key: `custom:${r!.id}` };
}

/** Sets what a role allows: a custom one, or this workspace's version of a built-in one. */
export async function saveRole(s: Session, key: string, list: string[]): Promise<Result> {
  if (!may(s.user, "team.manage")) return no(NOT_ALLOWED);
  if (key === "owner") return no("Owners can always do everything.");
  const old = await readRole(s.workspace.id, key);
  if (!old) return no("That role is gone.");
  const holds = (u: { isOwner: boolean; customRoleId: string | null; role: string }) =>
    !u.isOwner && (old.customRoleId ? u.customRoleId === old.customRoleId : !u.customRoleId && u.role === old.role);
  if (holds(s.user)) return no(OWN_ACCESS);
  const allow = permsIn(list);
  if (!mayGrant(s.user.perms, denied(allow), denied(old.allow))) return no(GRANT_ERROR);
  const on = allow.filter((p) => !old.allow.includes(p));
  const off = old.allow.filter((p) => !allow.includes(p));
  if (!on.length && !off.length) return { ok: true };
  await db.transaction(async (tx) => {
    if (old.customRoleId) {
      const baseRole = nearest(allow);
      await tx.update(customRoles).set({ allow, deny: [], baseRole }).where(eq(customRoles.id, old.customRoleId));
      await tx.update(workspaceUsers).set({ role: baseRole })
        .where(and(eq(workspaceUsers.workspaceId, s.workspace.id), eq(workspaceUsers.customRoleId, old.customRoleId), eq(workspaceUsers.isOwner, false)));
    } else {
      // A built-in role's name belongs to it, so no custom role can have it.
      await tx.insert(customRoles).values({ workspaceId: s.workspace.id, name: old.name, baseRole: key, builtIn: key, allow })
        .onConflictDoUpdate({ target: [customRoles.workspaceId, customRoles.name], set: { allow, deny: [], baseRole: key, builtIn: key } });
    }
  });
  const team = await db.select().from(workspaceUsers).where(eq(workspaceUsers.workspaceId, s.workspace.id));
  await dropDecision(s.workspace.id, team.filter(holds).map((u) => u.id));
  await auditAs(s.workspace.id, s.user, { action: "role.updated", target: { type: "role", id: old.customRoleId ?? key, label: old.name }, meta: { on, off } });
  return { ok: true };
}

/** Only a role nobody has. Its people get another role first, so nobody's access changes by surprise. */
export async function deleteRole(s: Session, key: string): Promise<Result> {
  if (!may(s.user, "team.manage")) return no(NOT_ALLOWED);
  const r = key.startsWith("custom:") ? await readRole(s.workspace.id, key) : null;
  if (!r?.customRoleId) return no("That role is gone.");
  const id = r.customRoleId;
  const [group] = await db.select({ name: scimGroups.displayName }).from(scimGroups)
    .where(and(eq(scimGroups.workspaceId, s.workspace.id), eq(scimGroups.roleKey, key))).limit(1);
  if (group) return no(`The group ${group.name} gives this role. Change that under Sign-in first.`);
  const done = await inTeam(s.workspace.id, async (tx) => {
    const [held] = await tx.select({ id: workspaceUsers.id }).from(workspaceUsers).where(eq(workspaceUsers.customRoleId, id)).limit(1);
    if (held) return false;
    await tx.delete(customRoles).where(eq(customRoles.id, id));
    return true;
  });
  if (!done) return no("Give the people with this role another one first.");
  await auditAs(s.workspace.id, s.user, { action: "role.deleted", target: { type: "role", id, label: r.name } });
  return { ok: true };
}

/** People other than `id` who can manage the team now. */
export async function otherManagers(workspaceId: string, id: string): Promise<WorkspaceUser[]> {
  const team = await db.select().from(workspaceUsers).where(and(eq(workspaceUsers.workspaceId, workspaceId), ne(workspaceUsers.id, id), hasAccess()));
  const ok = await Promise.all(team.map(async (u) => can(await permsFor({ id: u.id }), "team.manage")));
  return team.filter((_, i) => ok[i]);
}
