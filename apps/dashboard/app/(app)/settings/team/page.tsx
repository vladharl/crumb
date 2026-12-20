import { Avatar, Card, CardHead, Ic, Pill } from "@crumb/ui";
import { db, workspaceUsers, magicTokens, sessions, apiKeys, customRoles } from "@crumb/db";
import { RolesPanel } from "./RolesPanel";
import { isDemo } from "@/lib/demo";
import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { getActiveSession } from "@/lib/server";
import { formatDate } from "@/lib/timefmt";
import { InvitePanel, RemoveButton, ResendButton, RoleSelect } from "./InvitePanel";

export const dynamic = "force-dynamic";
export const metadata = { title: "Team & roles · Settings" };

export default async function SettingsTeamPage() {
  const { workspace, user: me } = await getActiveSession();
  const canInvite = me.role === "admin";

  const [team, sessionRows, pendingRows, keyRows, roles] = await Promise.all([
    db.select({
        id: workspaceUsers.id,
        name: workspaceUsers.name,
        email: workspaceUsers.email,
        role: workspaceUsers.role,
        customRoleId: workspaceUsers.customRoleId,
        initials: workspaceUsers.initials,
        createdAt: workspaceUsers.createdAt,
        deactivatedAt: workspaceUsers.deactivatedAt,
      })
      .from(workspaceUsers)
      .where(eq(workspaceUsers.workspaceId, workspace.id))
      .orderBy(asc(workspaceUsers.name)),

    db.select({ userId: sessions.workspaceUserId, c: sql<number>`COUNT(*)::int` })
      .from(sessions)
      .where(eq(sessions.workspaceId, workspace.id))
      .groupBy(sessions.workspaceUserId),

    db.select({ userId: magicTokens.workspaceUserId, c: sql<number>`COUNT(*)::int` })
      .from(magicTokens)
      .where(and(
        eq(magicTokens.workspaceId, workspace.id),
        isNull(magicTokens.consumedAt),
        gt(magicTokens.expiresAt, new Date()),
      ))
      .groupBy(magicTokens.workspaceUserId),

    // Active API keys by creator: removing a member deletes their keys (FK
    // cascade), so the remove confirm names them.
    db.select({ userId: apiKeys.createdByWorkspaceUserId, name: apiKeys.name })
      .from(apiKeys)
      .where(and(eq(apiKeys.workspaceId, workspace.id), isNull(apiKeys.revokedAt)))
      .orderBy(asc(apiKeys.name)),

    db.select().from(customRoles).where(eq(customRoles.workspaceId, workspace.id)).orderBy(asc(customRoles.name)),
  ]);
  const roleName = new Map(roles.map(r => [r.id, r.name]));
  const memberCount = new Map<string, number>();
  for (const m of team) if (m.customRoleId) memberCount.set(m.customRoleId, (memberCount.get(m.customRoleId) ?? 0) + 1);

  const sessionByUser = new Map(sessionRows.map(r => [r.userId, r.c]));
  const pendingByUser = new Map(pendingRows.map(r => [r.userId, r.c]));
  const keysByUser = new Map<string, string[]>();
  for (const k of keyRows) keysByUser.set(k.userId, [...(keysByUser.get(k.userId) ?? []), k.name]);

  return (
    <>
    <Card>
      <CardHead
        title={`Team & roles · ${team.length}`}
        after={<InvitePanel canInvite={canInvite} />}
      />
      <div className="list embed-stack">
        <div className="list-row head" style={{ gridTemplateColumns: "1.4fr 1fr 130px 120px 1.2fr" }}>
          <span>Member</span><span>Email</span><span>Role</span><span>Status</span><span></span>
        </div>
        {team.length === 0 && (
          <div className="card-body">
            <p className="text-sm muted" style={{ margin: 0 }}>No team members yet.</p>
          </div>
        )}
        {team.map(m => {
          const sessionCount = sessionByUser.get(m.id) ?? 0;
          const pendingCount = pendingByUser.get(m.id) ?? 0;
          const hasEverSignedIn = sessionCount > 0;
          const isPending = !hasEverSignedIn && pendingCount > 0;
          const isMe = m.id === me.id;
          return (
            // Not a link, so not dressed as one: no pointer, no hover wash
            // (.list-row's defaults are for clickable rows; inline beats :hover).
            <div key={m.id} className="list-row" style={{ gridTemplateColumns: "1.4fr 1fr 130px 120px 1.2fr", cursor: "default", background: "transparent" }}>
              <div className="row gap-3 center stack-full">
                <Avatar>{m.initials}</Avatar>
                <div className="col">
                  <span className="fw-med">{m.name}{isMe ? <span className="text-xs muted" style={{ marginLeft: 6 }}>you</span> : null}</span>
                  <span className="text-xs muted">
                    {formatDate(m.createdAt)}
                  </span>
                </div>
              </div>
              <span className="text-sm muted truncate">{m.email}</span>
              <span>
                {canInvite
                  ? <RoleSelect id={m.id} role={m.customRoleId ? `custom:${m.customRoleId}` : m.role} isMe={isMe}
                      roles={roles.map(r => ({ id: r.id, name: r.name }))} label={m.customRoleId ? roleName.get(m.customRoleId) : undefined} />
                  : <span className="text-sm">{m.customRoleId ? roleName.get(m.customRoleId) : m.role === "admin" ? "Admin" : m.role === "viewer" ? "Viewer" : "PM"}</span>}
              </span>
              <span>
                {m.deactivatedAt
                  ? <Pill>Turned off</Pill>
                  : isPending
                  ? <Pill ring>Pending</Pill>
                  : hasEverSignedIn
                    ? <Pill ring ringFill>Active</Pill>
                    : <Pill>Never signed in</Pill>}
              </span>
              <span className="row gap-2 center" style={{ justifyContent: "flex-end" }}>
                {isPending && canInvite ? <ResendButton id={m.id} /> : null}
                {canInvite && !isMe ? <RemoveButton id={m.id} name={m.name} keys={keysByUser.get(m.id) ?? []} /> : null}
              </span>
            </div>
          );
        })}
      </div>
    </Card>
    <Card>
      <CardHead title="Custom roles" after={<Pill ring>{roles.length}</Pill>} />
      <div className="card-body">
        <RolesPanel
          roles={roles.map(r => ({ id: r.id, name: r.name, baseRole: r.baseRole, deny: r.deny, members: memberCount.get(r.id) ?? 0 }))}
          canEdit={canInvite && !isDemo(workspace)}
        />
      </div>
    </Card>
    </>
  );
}
