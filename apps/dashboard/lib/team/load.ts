import "server-only";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  accessGrants, accessRequests, apiKeys, auditEvents, customRoles, db, items, magicTokens, oauthClients, oauthRefreshTokens, sessions, workspaceUsers,
} from "@crumb/db";
import { CLOSED_STATUSES } from "@crumb/ui";
import { FREE_MAIL } from "@/lib/account-match";
import type { Session } from "@/lib/auth";
import { ALL, BUILT_IN, can, customAllow, isPermission } from "@/lib/permissions";
import { extraOf, hasAccess, liveGrant, permsOf, theirRole } from "@/lib/permissions-db";
import { isDemo } from "@/lib/demo";
import { nameOf, sentence, TEAM_ACTIONS } from "./history";
import { groupOf, loadGroups } from "./groups";
import { openRequests } from "./requests";
import { finishedReviews, openReview } from "./review";
import { periodOf, type MemberView, type RecordRow, type RoleView, type TeamView } from "./types";

const domain = (email: string) => email.split("@")[1]?.toLowerCase() ?? "";

export async function loadRoles(workspaceId: string): Promise<RoleView[]> {
  const own = await db.select().from(customRoles).where(eq(customRoles.workspaceId, workspaceId)).orderBy(asc(customRoles.createdAt));
  return [
    ...BUILT_IN.map((b): RoleView => {
      const mine = own.find((r) => r.builtIn === b.value);
      return { key: b.value, name: b.label, allow: mine ? customAllow(mine) : [...b.allow], custom: false };
    }),
    ...own.filter((r) => !r.builtIn).map((r): RoleView => ({ key: `custom:${r.id}`, name: r.name, allow: customAllow(r), custom: true })),
  ];
}

export async function loadTeam({ workspace: ws, user: me }: Session): Promise<TeamView> {
  const [team, roles, grants, groups, requests, seen, tokens, keys, apps, open, events, reviews, current] = await Promise.all([
    db.select().from(workspaceUsers).where(eq(workspaceUsers.workspaceId, ws.id)).orderBy(asc(workspaceUsers.name)),
    loadRoles(ws.id),
    db.select().from(accessGrants).where(and(eq(accessGrants.workspaceId, ws.id), liveGrant())).orderBy(asc(accessGrants.createdAt)),
    loadGroups(ws.id),
    openRequests(ws.id),
    db.select({ id: sessions.workspaceUserId, at: sql<string>`max(${sessions.createdAt})` }).from(sessions).where(eq(sessions.workspaceId, ws.id)).groupBy(sessions.workspaceUserId),
    db.select({ id: magicTokens.workspaceUserId, used: sql<string | null>`max(${magicTokens.consumedAt})`, waiting: sql<boolean>`bool_or(${magicTokens.consumedAt} is null)` })
      .from(magicTokens).where(eq(magicTokens.workspaceId, ws.id)).groupBy(magicTokens.workspaceUserId),
    db.select({ id: apiKeys.createdByWorkspaceUserId, name: apiKeys.name }).from(apiKeys)
      .where(and(eq(apiKeys.workspaceId, ws.id), isNull(apiKeys.revokedAt), isNull(apiKeys.oauthClientId))).orderBy(asc(apiKeys.name)),
    db.selectDistinct({ id: oauthRefreshTokens.workspaceUserId, name: oauthClients.name }).from(oauthRefreshTokens)
      .innerJoin(oauthClients, eq(oauthClients.id, oauthRefreshTokens.clientId)).innerJoin(workspaceUsers, eq(workspaceUsers.id, oauthRefreshTokens.workspaceUserId))
      .where(eq(workspaceUsers.workspaceId, ws.id)),
    db.select({ id: items.assigneeId, n: sql<number>`count(*)::int` }).from(items)
      .where(and(eq(items.workspaceId, ws.id), isNull(items.mergedIntoId), sql`${items.assigneeId} is not null`, sql`${items.status} NOT IN ${[...CLOSED_STATUSES]}`)).groupBy(items.assigneeId),
    db.select().from(auditEvents).where(and(eq(auditEvents.workspaceId, ws.id), inArray(auditEvents.action, [...TEAM_ACTIONS]))).orderBy(desc(auditEvents.seq)).limit(300),
    finishedReviews(ws.id),
    openReview(ws.id),
  ]);

  const by = <T extends { id: string | null }>(rows: T[], id: string) => rows.filter((r) => r.id === id);
  const latest = (...d: Array<string | Date | null | undefined>) => {
    const t = d.flatMap((x) => (x ? [new Date(x).getTime()] : []));
    return t.length ? new Date(Math.max(...t)).toISOString() : null;
  };
  // The company's own address is the one the owners use. A free mailbox says nothing.
  const home = new Set(team.filter((u) => u.isOwner).map((u) => domain(u.email)).filter((d) => !FREE_MAIL.has(d)));
  const last = reviews[0]?.finishedAt ?? null;
  const since = (at: Date) => !!last && at > last;
  const touched = new Set(events.filter((e) => since(e.at)).map((e) => e.targetId));

  const members = team.map((u): MemberView => {
    const group = groupOf(groups, u.id);
    const roleKey = u.isOwner ? "owner" : u.customRoleId ? `custom:${u.customRoleId}` : u.role;
    const token = tokens.find((t) => t.id === u.id);
    const seenAt = latest(by(seen, u.id)[0]?.at, token?.used);
    const joined = !!(seenAt || u.guideCompletedAt || u.notificationsLastReadAt);
    const invited = events.find((e) => e.action === "member.invited" && e.targetId === u.id && !e.meta.resent);
    const allowed = roles.find((r) => r.key === roleKey)?.allow ?? [];
    return {
      id: u.id, name: u.name, email: u.email, initials: u.initials, roleKey,
      group: group && !u.roleSetHere && !u.isOwner ? group.name : null,
      wasGroup: group && u.roleSetHere ? group.name : null,
      invitedBy: invited ? nameOf(invited.actorLabel) : null,
      seen: seenAt,
      pending: !joined && !!token?.waiting,
      off: !!u.deactivatedAt || (!!u.accessEndsAt && u.accessEndsAt <= new Date()),
      endsAt: u.accessEndsAt?.toISOString() ?? null,
      outside: home.size > 0 && !home.has(domain(u.email)),
      extra: grants.filter((g) => g.workspaceUserId === u.id && isPermission(g.permission) && !allowed.includes(g.permission))
        .map((g) => ({ perm: g.permission as MemberView["extra"][number]["perm"], by: g.grantedByName, at: g.createdAt.toISOString(), until: g.expiresAt?.toISOString() ?? null })),
      keys: by(keys, u.id).map((k) => k.name),
      apps: by(apps, u.id).map((a) => a.name),
      openRequests: by(open, u.id)[0]?.n ?? 0,
      changed: since(u.createdAt) || touched.has(u.id) || touched.has(roleKey) || (!!u.customRoleId && touched.has(u.customRoleId)),
    };
  });

  return {
    me: me.id, iAmOwner: me.isOwner, mine: ALL.filter((p) => can(me.perms, p)),
    readOnly: isDemo(ws) || !can(me.perms, "team.manage"),
    members, roles, requests,
    period: periodOf(new Date()),
    finished: !!current?.finishedAt,
    decisions: current && !current.finishedAt ? current.decisions : {},
    reviews: reviews.map((r) => ({ id: r.id, period: r.period, finishedAt: r.finishedAt!.toISOString(), finishedBy: r.finishedByName ?? "", rows: (r.record ?? []) as RecordRow[] })),
    history: events.map((e) => ({ id: e.id, at: e.at.toISOString(), by: nameOf(e.actorLabel), text: sentence(e), memberId: e.targetType === "member" ? e.targetId : null, reviewId: e.action === "access.reviewed" ? e.targetId : null })),
  };
}

/** What one person can do, for someone who doesn't run the team. */
export async function loadMine({ workspace: ws, user: me }: Session) {
  const [grants, asked, groups, team] = await Promise.all([
    db.select().from(accessGrants).where(and(eq(accessGrants.workspaceUserId, me.id), liveGrant())),
    db.select({ perm: accessRequests.permission }).from(accessRequests).where(and(eq(accessRequests.workspaceUserId, me.id), eq(accessRequests.status, "open"))),
    loadGroups(ws.id),
    db.select({ user: workspaceUsers, custom: customRoles, extra: extraOf }).from(workspaceUsers).leftJoin(customRoles, theirRole())
      .where(and(eq(workspaceUsers.workspaceId, ws.id), hasAccess())).orderBy(asc(workspaceUsers.name)),
  ]);
  return {
    role: me.perms.roleName, group: me.isOwner || me.roleSetHere ? null : groupOf(groups, me.id)?.name ?? null,
    allow: ALL.filter((p) => can(me.perms, p)),
    until: Object.fromEntries(grants.flatMap((g) => (g.expiresAt ? [[g.permission, g.expiresAt.toISOString()]] : []))) as Record<string, string>,
    endsAt: me.accessEndsAt?.toISOString() ?? null,
    asked: asked.map((a) => a.perm),
    // Who can say yes: they run the team and have the permission themselves.
    givers: team.flatMap((t) => { const perms = permsOf(t.user, t.custom, t.extra); return can(perms, "team.manage") ? [{ name: t.user.name, allow: ALL.filter((p) => can(perms, p)) }] : []; }),
  };
}
export type MineView = Awaited<ReturnType<typeof loadMine>>;
