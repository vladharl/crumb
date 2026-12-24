import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  accessGrants, accessRequests, accessReviews, accounts, accountUsers, apiKeys, auditEvents, customRoles, db, items, magicTokens, scimGroups, sessions, workspaces, workspaceUsers,
  type Workspace, type WorkspaceUser,
} from "@crumb/db";
import { can, type Permission } from "@/lib/permissions";
import { permsFor } from "@/lib/permissions-db";
import type { RecordRow } from "@/lib/team/types";

// Who may change whose access, against Postgres (skipped locally when no
// database answers).

vi.stubEnv("NEXT_PUBLIC_CRUMB_EDITION", "cloud");
vi.stubEnv("CRUMB_TIER", "cloud");
vi.stubEnv("CRUMB_APP_URL", "http://localhost");
const at = vi.hoisted(() => ({ session: null as unknown }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: () => new Headers({ host: "localhost" }), cookies: () => ({ get: () => undefined }) }));
vi.mock("@/lib/email", () => ({ sendInvite: async () => false, emailConfigured: () => false }));
vi.mock("@/lib/auth", () => ({ requireSession: async () => at.session }));

const team = await import("@/app/(app)/settings/team/actions");
const sso = await import("@/ee/app/(app)/settings/sso/actions");
const { applyGroupRoles } = await import("@/ee/lib/sso/group-roles");
const { resolveApiKey, hashKey } = await import("@/lib/api-keys");
const { loadTeam } = await import("@/lib/team/load");
const { loadNeedsYou } = await import("@/lib/needs-you");

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const DAY = 86_400_000;
const inDays = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);

describe.skipIf(!reachable && !process.env.CI)("team access", () => {
  let ws: Workspace;
  let owner: WorkspaceUser, admin: WorkspaceUser, limited: WorkspaceUser, pm: WorkspaceUser, viewer: WorkspaceUser;
  let tight = "", open = "", mine = "";

  const as = async (user: WorkspaceUser) => { const s = { workspace: ws, user: { ...(await now(user))!, perms: await permsFor({ id: user.id }) } }; at.session = s; return s; };
  const person = async (name: string, over: Partial<typeof workspaceUsers.$inferInsert> = {}) =>
    (await db.insert(workspaceUsers).values({ workspaceId: ws.id, email: `${name}@acme.test`, name, initials: "X", role: "viewer", ...over }).returning())[0]!;
  const role = async (name: string, allow: Permission[], baseRole = "pm") =>
    (await db.insert(customRoles).values({ workspaceId: ws.id, name, baseRole, allow }).returning())[0]!.id;
  const now = async (u: { id: string }) => (await db.select().from(workspaceUsers).where(eq(workspaceUsers.id, u.id)))[0];
  const does = async (u: { id: string }, p: Permission) => can(await permsFor({ id: u.id }), p);
  const invite = (email: string, r = "viewer", ends = "") => team.inviteTeammate({ email, name: "New Person", role: r, ends });
  const log = async (action: string) => db.select().from(auditEvents).where(and(eq(auditEvents.workspaceId, ws.id), eq(auditEvents.action, action)));

  beforeEach(async () => {
    [ws] = (await db.insert(workspaces).values({ slug: `team-${randomUUID().slice(0, 8)}`, name: "Team", enterprise: true }).returning()) as [Workspace];
    mine = await role("Team lead", ["requests.edit", "team.manage"], "admin");
    tight = await role("Tight", ["requests.edit"]);
    open = await role("Open", ["requests.edit", "arr.view"]);
    owner = await person("owner", { role: "admin", isOwner: true });
    admin = await person("admin", { role: "admin" });
    limited = await person("limited", { role: "admin", customRoleId: mine });
    pm = await person("pm", { role: "pm" });
    viewer = await person("viewer");
  });
  const made: string[] = [];
  beforeEach(() => { made.push(ws.id); });
  afterAll(async () => { for (const id of made) await db.delete(workspaces).where(eq(workspaces.id, id)); });

  it("refuses everything to someone who can't manage the team", async () => {
    await as(pm);
    const tries = await Promise.all([
      invite("x@acme.test"), team.resendInvite(viewer.id), team.changeRole(viewer.id, "pm"), team.giveRoleBack(viewer.id), team.setEndDate(viewer.id, inDays(3)),
      team.removeMember(viewer.id, ""), team.giveExtra(viewer.id, "arr.view", "7"), team.takeExtra(viewer.id, "arr.view"), team.answerRequest(randomUUID(), true),
      team.addRole("New", []), team.saveRole("viewer", ["arr.view"]), team.deleteRole(`custom:${tight}`), team.decideAccess(viewer.id, "keep"), team.finishReview(), team.keepAll([viewer.id]),
    ]);
    expect(tries.filter((r) => r.ok)).toEqual([]);
    expect(await now(viewer)).toEqual(viewer);
  });

  it("keeps people from changing their own access", async () => {
    await as(limited);
    expect((await team.changeRole(limited.id, "admin")).ok).toBe(false);
    expect((await team.giveExtra(limited.id, "requests.edit", "7")).ok).toBe(false);
    expect((await team.saveRole(`custom:${mine}`, ["requests.edit", "team.manage"])).ok).toBe(false);
    await as(admin);
    expect((await team.saveRole("admin", ["team.manage"])).ok).toBe(false);
    expect((await team.setEndDate(admin.id, "")).ok).toBe(false);
  });

  it("keeps a limited manager within their own access", async () => {
    await as(limited);
    expect((await team.changeRole(viewer.id, "admin")).ok).toBe(false);
    expect((await team.changeRole(viewer.id, `custom:${open}`)).ok).toBe(false);
    expect((await team.giveExtra(viewer.id, "arr.view", "7")).ok).toBe(false);
    expect((await invite("wide@acme.test", "pm")).ok).toBe(false);
    expect((await team.addRole("Wide", ["arr.view"])).ok).toBe(false);
    expect((await team.saveRole(`custom:${tight}`, ["requests.edit", "arr.view"])).ok).toBe(false);
    expect((await team.resendInvite(pm.id)).ok).toBe(false);
    expect((await team.changeRole(viewer.id, `custom:${tight}`)).ok).toBe(true);
    expect(await does(viewer, "requests.edit")).toBe(true);
  });

  it("lets only an owner make, change or remove an owner, and keeps one", async () => {
    await as(admin);
    expect((await team.changeRole(pm.id, "owner")).ok).toBe(false);
    expect((await team.changeRole(owner.id, "viewer")).ok).toBe(false);
    expect((await team.removeMember(owner.id, "")).ok).toBe(false);
    expect((await invite("o@acme.test", "owner")).ok).toBe(false);
    await as(owner);
    expect((await team.changeRole(pm.id, "owner")).ok).toBe(true);
    expect((await now(pm))!.isOwner).toBe(true);
    // Two owners taking each other's role away at once: one of them stays.
    const [a, b] = [await as(owner), { ...(await as(pm)) }];
    const access = await import("@/lib/team/access");
    const r = await Promise.all([access.changeRole(a as never, pm.id, "viewer"), access.changeRole(b as never, owner.id, "viewer")]);
    expect(r.filter((x) => x.ok)).toHaveLength(1);
    expect(await db.select().from(workspaceUsers).where(and(eq(workspaceUsers.workspaceId, ws.id), eq(workspaceUsers.isOwner, true)))).toHaveLength(1);
  });

  it("never touches a person or role of another workspace", async () => {
    const [far] = await db.insert(workspaces).values({ slug: `far-${randomUUID().slice(0, 8)}`, name: "Far" }).returning();
    made.push(far!.id);
    const [them] = await db.insert(workspaceUsers).values({ workspaceId: far!.id, email: "t@far.test", name: "Them", initials: "T", role: "viewer" }).returning();
    const [theirs] = await db.insert(customRoles).values({ workspaceId: far!.id, name: "Theirs", baseRole: "pm", allow: [] }).returning();
    await as(owner);
    expect((await team.changeRole(them!.id, "pm")).ok).toBe(false);
    expect((await team.removeMember(them!.id, "")).ok).toBe(false);
    expect((await team.changeRole(viewer.id, `custom:${theirs!.id}`)).ok).toBe(false);
    expect((await team.saveRole(`custom:${theirs!.id}`, ["arr.view"])).ok).toBe(false);
    expect((await team.removeMember(viewer.id, them!.id)).ok).toBe(false);
  });

  it("invites into any role with an end date, and makes links only for people who haven't joined", async () => {
    await as(owner);
    expect((await invite("c@acme.test", `custom:${tight}`, inDays(5))).ok).toBe(true);
    const [c] = await db.select().from(workspaceUsers).where(and(eq(workspaceUsers.workspaceId, ws.id), eq(workspaceUsers.email, "c@acme.test")));
    expect([c!.customRoleId, c!.accessEndsAt?.toISOString()]).toEqual([tight, `${inDays(5)}T23:59:59.000Z`]);
    expect((await invite("d@acme.test", "viewer", "2020-01-01")).ok).toBe(false);
    expect((await invite("d@acme.test", "owner", inDays(5))).ok).toBe(false);
    expect((await team.resendInvite(c!.id)).ok).toBe(true);
    // Used a link once, or signed in now: no new link, however they are asked for.
    await db.insert(magicTokens).values({ workspaceId: ws.id, workspaceUserId: pm.id, token: randomUUID(), expiresAt: new Date(), consumedAt: new Date() });
    await db.insert(sessions).values({ workspaceId: ws.id, workspaceUserId: viewer.id, tokenHash: randomUUID(), expiresAt: new Date(Date.now() + DAY) });
    for (const u of [pm, viewer]) {
      expect((await team.resendInvite(u.id)).ok).toBe(false);
      expect((await invite(u.email)).ok).toBe(false);
      expect(await db.select().from(magicTokens).where(and(eq(magicTokens.workspaceUserId, u.id), isNull(magicTokens.consumedAt)))).toEqual([]);
    }
  });

  it("ends extra access by itself, takes it back, and gives it again", async () => {
    await as(owner);
    expect((await team.giveExtra(viewer.id, "arr.view", "7")).ok).toBe(true);
    expect(await does(viewer, "arr.view")).toBe(true);
    expect((await team.giveExtra(viewer.id, "arr.view", "7")).ok).toBe(false);
    await db.update(accessGrants).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(accessGrants.workspaceUserId, viewer.id));
    expect(await does(viewer, "arr.view")).toBe(false);
    expect((await team.giveExtra(viewer.id, "arr.view", "")).ok).toBe(true);
    expect((await team.takeExtra(viewer.id, "arr.view")).ok).toBe(true);
    expect(await does(viewer, "arr.view")).toBe(false);
    expect(await log("access.granted")).toHaveLength(2);
  });

  it("stops an API key when its maker's access ends, and gives it no more than they have", async () => {
    const raw = `crumb_sk_${randomUUID()}`;
    await db.insert(apiKeys).values({ workspaceId: ws.id, createdByWorkspaceUserId: viewer.id, name: "K", tokenHash: hashKey(raw), prefix: "crumb" });
    const key = await resolveApiKey(raw);
    expect(key && can(key.perms, "arr.view")).toBe(false);
    await as(owner);
    await team.giveExtra(viewer.id, "arr.view", "1");
    expect(can((await resolveApiKey(raw))!.perms, "arr.view")).toBe(true);
    await db.update(workspaceUsers).set({ accessEndsAt: new Date(Date.now() - 1000) }).where(eq(workspaceUsers.id, viewer.id));
    expect(await resolveApiKey(raw)).toBeNull();
  });

  it("answers a request once, with access the answerer has", async () => {
    await as(viewer);
    expect((await team.askForAccess("arr.view", "7", "")).ok).toBe(false);
    expect((await team.askForAccess("arr.view", "7", "Renewal call")).ok).toBe(true);
    await team.askForAccess("arr.view", "7", "Again");
    const [r] = await db.select().from(accessRequests).where(eq(accessRequests.workspaceId, ws.id));
    expect(await db.select().from(accessRequests).where(eq(accessRequests.workspaceId, ws.id))).toHaveLength(1);
    const asks = async (u: WorkspaceUser) => (await loadNeedsYou(ws, (await as(u)).user)).filter((n) => n.kind === "access").length;
    expect([await asks(admin), await asks(limited), await asks(pm)]).toEqual([1, 1, 0]);
    await as(limited);
    expect((await team.answerRequest(r!.id, true)).ok).toBe(false);
    await as(admin);
    expect((await team.answerRequest(r!.id, true)).ok).toBe(true);
    expect((await team.answerRequest(r!.id, false)).ok).toBe(false);
    expect(await does(viewer, "arr.view")).toBe(true);
    const [g] = await db.select().from(accessGrants).where(eq(accessGrants.workspaceUserId, viewer.id));
    expect(Math.round((g!.expiresAt!.getTime() - Date.now()) / DAY)).toBe(7);
  });

  it("changes built-in and custom roles for everyone who has them, and only here", async () => {
    await as(owner);
    expect((await team.saveRole("pm", ["requests.edit"])).ok).toBe(true);
    expect([await does(pm, "requests.edit"), await does(pm, "arr.view")]).toEqual([true, false]);
    expect((await team.saveRole("pm", ["requests.edit", "arr.view"])).ok).toBe(true);
    expect(await does(pm, "arr.view")).toBe(true);
    expect((await team.saveRole("owner", [])).ok).toBe(false);
    await team.changeRole(viewer.id, `custom:${tight}`);
    expect((await team.saveRole(`custom:${tight}`, ["team.manage"])).ok).toBe(true);
    expect([(await now(viewer))!.role, await does(viewer, "team.manage"), await does(viewer, "requests.edit")]).toEqual(["admin", true, false]);
    expect((await team.addRole("pm", [])).ok).toBe(false);
    expect((await team.addRole("TIGHT", [])).ok).toBe(false);
    expect((await team.deleteRole(`custom:${tight}`)).ok).toBe(false);
    await team.changeRole(viewer.id, "viewer");
    expect((await team.deleteRole(`custom:${tight}`)).ok).toBe(true);
  });

  it("hands over open requests when someone leaves", async () => {
    const [acct] = await db.insert(accounts).values({ workspaceId: ws.id, name: "Acme", externalId: randomUUID() } as typeof accounts.$inferInsert).returning();
    const [sub] = await db.insert(accountUsers).values({ workspaceId: ws.id, accountId: acct!.id, email: "c@acme.co", name: "C", initials: "C" } as typeof accountUsers.$inferInsert).returning();
    const add = async (status: string, n: number) => (await db.insert(items).values({ workspaceId: ws.id, accountId: acct!.id, submitterId: sub!.id, seq: n, shortId: `FB-${n}`, type: "idea", title: "T", status, assigneeId: pm.id }).returning())[0]!;
    const [a, b] = [await add("new", 1), await add("shipped", 2)];
    await as(owner);
    expect((await team.removeMember(pm.id, viewer.id)).ok).toBe(false); // a viewer can't work on requests
    expect((await team.removeMember(pm.id, admin.id)).ok).toBe(true);
    const whose = async (id: string) => (await db.select({ a: items.assigneeId }).from(items).where(eq(items.id, id)))[0]!.a;
    expect([await whose(a.id), await whose(b.id)]).toEqual([admin.id, null]);
    expect(await now(pm)).toBeUndefined();
  });

  it("holds a role changed here against its group until it is given back", async () => {
    await db.insert(scimGroups).values({ workspaceId: ws.id, displayName: "Product", memberIds: [viewer.id, owner.id], roleKey: "pm" });
    expect(await applyGroupRoles(ws.id)).toBe(1); // never an owner
    expect((await now(owner))!.isOwner).toBe(true);
    await as(owner);
    await team.changeRole(viewer.id, "support");
    expect(await applyGroupRoles(ws.id)).toBe(0);
    expect((await now(viewer))!.role).toBe("support");
    expect((await team.giveRoleBack(viewer.id)).ok).toBe(true);
    expect([(await now(viewer))!.role, (await now(viewer))!.roleSetHere]).toEqual(["pm", false]);
  });

  it("runs a review: one answer each, never about yourself, removals at the end, and a record", async () => {
    await as(admin);
    expect((await team.decideAccess(admin.id, "keep")).ok).toBe(false);
    expect((await team.decideAccess(owner.id, "remove")).ok).toBe(false);
    expect((await team.keepAll([owner.id, limited.id, pm.id])).ok).toBe(true);
    expect((await team.finishReview()).ok).toBe(false);
    expect((await team.decideAccess(viewer.id, "remove", "Left in May")).ok).toBe(true);
    // Access that changes after "keep" needs a new answer.
    await team.giveExtra(pm.id, "keys.create", "7");
    await as(owner);
    await team.keepAll([admin.id]);
    expect((await team.finishReview()).ok).toBe(false);
    expect((await team.decideAccess(pm.id, "role:support")).ok).toBe(true);
    expect(await now(viewer)).toBeDefined();
    expect((await team.finishReview()).ok).toBe(true);
    expect(await now(viewer)).toBeUndefined();
    const [r] = await db.select().from(accessReviews).where(eq(accessReviews.workspaceId, ws.id));
    const rec = r!.record as RecordRow[];
    expect(rec.map((x) => [x.name, x.decision, x.by]).sort()).toEqual([["admin", "keep", "owner"], ["limited", "keep", "admin"], ["owner", "keep", "admin"], ["pm", "change", "owner"], ["viewer", "remove", "admin"]]);
    expect(rec.find((x) => x.name === "viewer")!.note).toBe("Left in May");
    expect(rec.find((x) => x.name === "pm")).toMatchObject({ role: "Support", from: "PM" });
    expect((await team.decideAccess(pm.id, "keep")).ok).toBe(false);
    const view = await loadTeam((await as(owner)) as never);
    expect([view.finished, view.reviews.length, view.history[0]!.text]).toEqual([true, 1, expect.stringContaining("3 kept, 1 changed, 1 removed")]);
  });

  it("lets a person who runs the team alone keep their own access in a review", async () => {
    await db.delete(workspaceUsers).where(and(eq(workspaceUsers.workspaceId, ws.id), sql`${workspaceUsers.id} <> ${owner.id}`));
    await as(owner);
    expect((await team.decideAccess(owner.id, "remove")).ok).toBe(false);
    expect((await team.decideAccess(owner.id, "keep")).ok).toBe(true);
    expect((await team.finishReview()).ok).toBe(true);
  });

  it("keeps sign-in and group settings for people with an admin's access", async () => {
    await as(limited);
    expect((await sso.setEnforced(false)).ok).toBe(false);
    expect((await sso.createScimToken()).ok).toBe(false);
    expect((await sso.setGroupRole(randomUUID(), "admin")).ok).toBe(false);
    await as(admin);
    expect((await sso.createScimToken()).ok).toBe(true);
    // Everyone in the group gets its role, so it can't hold more than the person who maps it has.
    const [g] = await db.insert(scimGroups).values({ workspaceId: ws.id, displayName: "Helpdesk", memberIds: [viewer.id] }).returning();
    const vault = await role("Vault", ["phi.open"], "viewer");
    expect((await sso.setGroupRole(g!.id, `custom:${vault}`)).ok).toBe(false);
    expect((await sso.setGroupRole(g!.id, "owner")).ok).toBe(false);
    expect((await sso.setGroupRole(g!.id, "support")).ok).toBe(true);
    expect((await now(viewer))!.role).toBe("support");
    await as(owner);
    expect((await sso.setGroupRole(g!.id, `custom:${vault}`)).ok).toBe(true);
  });
});
