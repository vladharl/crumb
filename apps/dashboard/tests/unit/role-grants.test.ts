import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { auditEvents, customRoles, db, magicTokens, sessions, workspaces, workspaceUsers, type Workspace, type WorkspaceUser } from "@crumb/db";
import { mayGrant } from "@/lib/permissions";

// Who may hand out which role. The rule first, then the team, role and SSO
// actions against Postgres (skipped locally when no database answers).

vi.stubEnv("NEXT_PUBLIC_CRUMB_EDITION", "cloud");
vi.stubEnv("CRUMB_TIER", "cloud");
vi.stubEnv("CRUMB_APP_URL", "http://localhost");
const at = vi.hoisted(() => ({ session: null as unknown }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: () => new Headers({ host: "localhost" }), cookies: () => ({ get: () => undefined }) }));
vi.mock("@/lib/email", () => ({ sendInvite: async () => false }));
vi.mock("@/lib/auth", () => ({ requireSession: async () => at.session }));

const team = await import("@/app/(app)/settings/team/actions");
const roles = await import("@/app/(app)/settings/team/role-actions");
const sso = await import("@/ee/app/(app)/settings/sso/actions");

describe("mayGrant", () => {
  const limited = { deny: new Set(["arr.view"] as const) };
  it("lets full access grant anything", () => expect(mayGrant({ deny: new Set() }, [])).toBe(true));
  it("keeps the granter's own limits in what they hand out", () => {
    expect(mayGrant(limited, [])).toBe(false);
    expect(mayGrant(limited, ["data.export"])).toBe(false);
    expect(mayGrant(limited, ["arr.view", "data.export"])).toBe(true);
  });
  it("is not in the way of access the person already has", () => {
    expect(mayGrant(limited, [], [])).toBe(true);
    expect(mayGrant(limited, [], ["arr.view"])).toBe(false);
  });
});

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("team and role actions", () => {
  let ws: Workspace;
  let full: WorkspaceUser, limited: WorkspaceUser, other: WorkspaceUser, pending: WorkspaceUser;
  let mine = "", tight = "", open = "";

  const as = (user: WorkspaceUser) => { at.session = { workspace: ws, user }; };
  const person = async (name: string, role: string, customRoleId: string | null = null) =>
    (await db.insert(workspaceUsers).values({ workspaceId: ws.id, email: `${name}@acme.test`, name, initials: "X", role, customRoleId }).returning())[0]!;
  const role = async (name: string, baseRole: string, deny: string[]) =>
    (await db.insert(customRoles).values({ workspaceId: ws.id, name, baseRole, deny }).returning())[0]!.id;
  const now = async (u: WorkspaceUser) => (await db.select().from(workspaceUsers).where(eq(workspaceUsers.id, u.id)))[0]!;
  const links = (u: WorkspaceUser) => db.select().from(magicTokens).where(eq(magicTokens.workspaceUserId, u.id));
  const invite = (email: string, r = "viewer") => { const f = new FormData(); f.set("email", email); f.set("name", "New Person"); f.set("role", r); return team.inviteTeammate(f); };

  beforeAll(async () => {
    [ws] = (await db.insert(workspaces).values({ slug: `grants-${randomUUID().slice(0, 8)}`, name: "Grants", enterprise: true }).returning()) as [Workspace];
    mine = await role("Admin, no ARR", "admin", ["arr.view"]);
    tight = await role("PM, no ARR, no export", "pm", ["arr.view", "data.export"]);
    open = await role("PM, no export", "pm", ["data.export"]);
    full = await person("full", "admin");
    limited = await person("limited", "admin", mine);
    other = await person("other", "pm", tight);
    pending = await person("pending", "viewer");
    await db.insert(sessions).values({ workspaceId: ws.id, workspaceUserId: full.id, tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 864e5) });
  });
  afterAll(async () => { if (ws) await db.delete(workspaces).where(eq(workspaces.id, ws.id)); });

  it("keeps people from changing or deleting the role they hold", async () => {
    as(limited);
    expect((await roles.updateRole(mine, { name: "Admin, no ARR", baseRole: "admin", deny: [] })).ok).toBe(false);
    expect((await roles.updateRole(mine, { name: "Renamed", baseRole: "admin", deny: ["arr.view"] })).ok).toBe(false);
    expect((await roles.deleteRole(mine)).ok).toBe(false);
    expect((await db.select().from(customRoles).where(eq(customRoles.id, mine)))[0]!.deny).toEqual(["arr.view"]);
  });

  it("keeps a limited admin's roles within their own limits", async () => {
    as(limited);
    expect((await roles.createRole({ name: "Wide", baseRole: "admin", deny: [] })).ok).toBe(false);
    expect((await roles.createRole({ name: "Narrow", baseRole: "pm", deny: ["arr.view"] })).ok).toBe(true);
    expect((await roles.updateRole(tight, { name: "T", baseRole: "pm", deny: ["data.export"] })).ok).toBe(false);
    expect((await roles.deleteRole(tight)).ok).toBe(false);
  });

  it("keeps a limited admin from giving someone more than they have", async () => {
    as(limited);
    expect((await team.changeRole(other.id, "admin")).ok).toBe(false);
    expect((await team.changeRole(other.id, `custom:${open}`)).ok).toBe(false);
    expect((await now(other)).customRoleId).toBe(tight);
    expect((await team.changeRole(limited.id, "admin")).ok).toBe(false);
    expect((await team.changeRole(pending.id, `custom:${tight}`)).ok).toBe(true);
    expect((await invite("second@acme.test")).ok).toBe(false);
    as(full);
    expect((await team.changeRole(pending.id, "viewer")).ok).toBe(true);
  });

  it("keeps sign-in and group settings for full access", async () => {
    as(limited);
    expect((await sso.setEnforced(false)).ok).toBe(false);
    expect((await sso.createScimToken()).ok).toBe(false);
    expect((await sso.setGroupRole(randomUUID(), "admin")).ok).toBe(false);
    as(full);
    expect((await sso.createScimToken()).ok).toBe(true);
  });

  it("makes invite links only for people who haven't joined", async () => {
    as(full);
    const byLink = await person("bylink", "admin");
    await db.insert(magicTokens).values({ workspaceId: ws.id, workspaceUserId: byLink.id, token: randomUUID(), expiresAt: new Date(), consumedAt: new Date() });
    const other2 = await person("onsite", "admin");
    await db.insert(sessions).values({ workspaceId: ws.id, workspaceUserId: other2.id, tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 864e5) });
    for (const u of [byLink, other2]) {
      const before = (await links(u)).length;
      expect((await team.resendInvite(u.id)).ok).toBe(false);
      expect((await invite(u.email)).ok).toBe(false);
      expect(await links(u)).toHaveLength(before);
    }
    expect((await team.resendInvite(pending.id)).ok).toBe(true);
    const logged = await db.select().from(auditEvents).where(and(eq(auditEvents.workspaceId, ws.id), eq(auditEvents.action, "member.invited")));
    expect(logged.map(e => e.targetId)).toContain(pending.id);
    expect((await invite("new@acme.test")).ok).toBe(true);
  });
});
