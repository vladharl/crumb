import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { db, apiKeys, auditEvents, customRoles, scimGroups, scimTokens, sessions, workspaces, workspaceUsers, type WorkspaceUser } from "@crumb/db";

// SSO and SCIM (ee): the pure parsers, then the SCIM endpoint against
// Postgres. Skipped locally when no database answers; CI has one.

vi.stubEnv("NEXT_PUBLIC_CRUMB_EDITION", "cloud");
vi.stubEnv("CRUMB_TIER", "cloud");

const { patchToInput, patchMembers, readUser, newScimToken } = await import("@/ee/lib/sso/scim");
const { cleanCert, normalizeDomain } = await import("@/ee/lib/sso/settings");
const { emailAllowed } = await import("@/ee/lib/sso/connection");
const { resolveApiKey, newApiKey } = await import("@/lib/api-keys");
const route = await import("@/ee/app/api/scim/v2/[[...path]]/route");
const { pickRole } = await import("@/ee/lib/sso/group-roles");

const user = { name: "Ada Lovelace", email: "ada@acme.com" } as WorkspaceUser;

describe("SCIM parsing", () => {
  it("reads Okta-style PATCH ops by path", () => {
    expect(patchToInput(user, [{ op: "replace", path: "active", value: false }])).toEqual({ active: false });
    expect(patchToInput(user, [{ op: "Replace", path: "name.familyName", value: "King" }]).name).toBe("Ada King");
    expect(patchToInput(user, [{ op: "replace", path: 'emails[type eq "work"].value', value: "Ada@Acme.com" }]).email).toBe("ada@acme.com");
  });

  it("reads Entra-style PATCH ops with a value object and string booleans", () => {
    expect(patchToInput(user, [{ op: "Replace", value: { active: "False", "name.givenName": "Augusta" } }]))
      .toEqual({ active: false, name: "Augusta Lovelace" });
    expect(patchToInput(user, [{ op: "replace", value: { name: { givenName: "A", familyName: "B" } } }]).name).toBe("A B");
  });

  it("reads a SCIM user body", () => {
    expect(readUser({ userName: " Bo@Acme.com ", name: { givenName: "Bo", familyName: "Li" }, emails: [{ value: "bo@acme.com", primary: true }], active: true, externalId: "00u1" }))
      .toEqual({ userName: "bo@acme.com", email: "bo@acme.com", name: "Bo Li", active: true, externalId: "00u1" });
  });

  it("applies group member add, filtered remove and replace", () => {
    const a = randomUUID(), b = randomUUID(), c = randomUUID();
    expect(patchMembers([a], [{ op: "add", path: "members", value: [{ value: b }, { value: "nope" }] }]).members).toEqual([a, b]);
    expect(patchMembers([a, b], [{ op: "remove", path: `members[value eq "${a}"]` }]).members).toEqual([b]);
    expect(patchMembers([a, b], [{ op: "replace", path: "members", value: [{ value: c }] }]).members).toEqual([c]);
    expect(patchMembers([a], [{ op: "replace", value: { displayName: "Eng" } }])).toEqual({ members: [a], displayName: "Eng" });
  });
});

describe("SCIM group to role", () => {
  const customs = new Map([["c1", { baseRole: "pm", name: "PM, no ARR" }], ["c2", { baseRole: "admin", name: "Ops admin" }]]);
  it("picks the strongest mapped role", () => {
    expect(pickRole(["viewer", "pm"], customs)?.role).toBe("pm");
    expect(pickRole(["pm", "custom:c1"], customs)).toEqual({ role: "pm", customRoleId: null, label: "pm" });
    expect(pickRole(["custom:c1", "viewer"], customs)).toEqual({ role: "pm", customRoleId: "c1", label: "PM, no ARR" });
    expect(pickRole(["custom:c2", "pm"], customs)?.customRoleId).toBe("c2");
  });
  it("ignores unknown keys", () => {
    expect(pickRole(["custom:gone", "owner"], customs)).toBeNull();
    expect(pickRole([], customs)).toBeNull();
  });
});

describe("SSO settings checks", () => {
  it("accepts company domains and refuses public mail and junk", () => {
    expect(normalizeDomain(" @Acme.COM. ")).toBe("acme.com");
    expect(normalizeDomain("gmail.com")).toBeNull();
    expect(normalizeDomain("not a domain")).toBeNull();
  });

  it("keeps a PEM certificate as bare base64", () => {
    const body = "MII" + "A".repeat(300);
    expect(cleanCert(`-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----`)).toBe(body);
    expect(cleanCert("hello")).toBeNull();
  });

  it("lets an IdP sign in only verified domains", () => {
    expect(emailAllowed("x@acme.com", ["acme.com"])).toBe(true);
    expect(emailAllowed("x@evil.com", ["acme.com"])).toBe(false);
    expect(emailAllowed("x@sub.acme.com", ["acme.com"])).toBe(false);
  });
});

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("SCIM endpoint", () => {
  let wsId = "";
  let token = "";
  let adminId = "";

  const call = async (method: string, path: string, body?: unknown, auth = token) => {
    const req = new NextRequest(`http://localhost/api/scim/v2/${path}`, {
      method, headers: { authorization: `Bearer ${auth}`, "content-type": "application/scim+json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const res = await (route as unknown as Record<string, (r: NextRequest, c: { params: Promise<{ path: string[] }> }) => Promise<Response>>)[method](req, { params: Promise.resolve({ path: path.split("?")[0].split("/").filter(Boolean) }) });
    return { status: res.status, json: res.status === 204 ? null : await res.json() };
  };

  beforeAll(async () => {
    const [ws] = await db.insert(workspaces)
      .values({ slug: `scim-${randomUUID().slice(0, 8)}`, name: "SCIM test", enterprise: true })
      .returning({ id: workspaces.id });
    wsId = ws.id;
    const [a] = await db.insert(workspaceUsers).values({ workspaceId: wsId, email: "admin@acme.com", name: "Admin", initials: "AD", role: "admin", isOwner: true }).returning();
    adminId = a.id;
    const t = newScimToken();
    token = t.raw;
    await db.insert(scimTokens).values({ workspaceId: wsId, tokenHash: t.hash, prefix: t.prefix });
  });

  afterAll(async () => {
    if (wsId) await db.delete(workspaces).where(eq(workspaces.id, wsId));
  });

  it("refuses a bad token", async () => {
    expect((await call("GET", "Users", undefined, "crumb_scim_nope")).status).toBe(401);
  });

  it("creates, finds and deprovisions a user, ending their sessions and keys", async () => {
    const made = await call("POST", "Users", { userName: "bo@acme.com", name: { givenName: "Bo", familyName: "Li" }, active: true, externalId: "00u1" });
    expect(made.status).toBe(201);
    expect(made.json.active).toBe(true);
    const id = made.json.id as string;

    expect((await call("POST", "Users", { userName: "bo@acme.com" })).status).toBe(409);
    const found = await call("GET", `Users?filter=${encodeURIComponent('userName eq "BO@acme.com"')}`);
    expect(found.json.totalResults).toBe(1);

    await db.insert(sessions).values({ workspaceId: wsId, workspaceUserId: id, tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 864e5) });
    const key = newApiKey();
    const raw = key.raw;
    await db.insert(apiKeys).values({ workspaceId: wsId, name: "k", tokenHash: key.hash, prefix: key.prefix, createdByWorkspaceUserId: id });
    expect(await resolveApiKey(raw)).not.toBeNull();

    const off = await call("PATCH", `Users/${id}`, { schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], Operations: [{ op: "replace", path: "active", value: false }] });
    expect(off.json.active).toBe(false);
    expect(await db.select().from(sessions).where(eq(sessions.workspaceUserId, id))).toHaveLength(0);
    expect(await resolveApiKey(raw)).toBeNull();
  });

  it("never turns off the last owner", async () => {
    expect((await call("DELETE", `Users/${adminId}`)).status).toBe(409);
  });

  it("keeps groups and their members", async () => {
    const [u] = await db.select().from(workspaceUsers).where(eq(workspaceUsers.email, "bo@acme.com"));
    const g = await call("POST", "Groups", { displayName: "Eng", members: [{ value: u.id }, { value: randomUUID() }] });
    expect(g.status).toBe(201);
    expect(g.json.members.map((m: { value: string }) => m.value)).toEqual([u.id]);
    const p = await call("PATCH", `Groups/${g.json.id}`, { Operations: [{ op: "remove", path: `members[value eq "${u.id}"]` }] });
    expect(p.json.members).toEqual([]);
    expect((await call("DELETE", `Groups/${g.json.id}`)).status).toBe(204);
  });

  it("gives members of a mapped group its role, and logs it", async () => {
    const made = await call("POST", "Users", { userName: "cy@acme.com", active: true });
    const id = made.json.id as string;
    const [cr] = await db.insert(customRoles).values({ workspaceId: wsId, name: "PM, no ARR", baseRole: "pm", deny: ["arr.view"] }).returning();
    const g = await call("POST", "Groups", { displayName: "Product" });
    await db.update(scimGroups).set({ roleKey: `custom:${cr.id}` }).where(eq(scimGroups.id, g.json.id));
    await call("PATCH", `Groups/${g.json.id}`, { Operations: [{ op: "add", path: "members", value: [{ value: id }] }] });
    const [u] = await db.select().from(workspaceUsers).where(eq(workspaceUsers.id, id));
    expect([u.role, u.customRoleId]).toEqual(["pm", cr.id]);

    const actions = (await db.select({ a: auditEvents.action }).from(auditEvents).where(eq(auditEvents.workspaceId, wsId))).map(r => r.a);
    expect(actions).toEqual(expect.arrayContaining(["scim.user_created", "scim.user_deactivated", "member.role_changed"]));
  });

  it("serves the discovery documents", async () => {
    expect((await call("GET", "ServiceProviderConfig")).json.patch.supported).toBe(true);
    expect((await call("GET", "ResourceTypes")).json.totalResults).toBe(2);
  });
});
