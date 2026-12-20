import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, apiKeys, scimGroups, scimTokens, sessions, workspaces, workspaceUsers, type WorkspaceUser, type Workspace } from "@crumb/db";
import { scimEntitled } from "@/lib/sso-gate";
import { spUrls } from "./connection";

// Licensed under the Business Source License 1.1 (see ee/LICENSE).
//
// SCIM 2.0 (RFC 7643, 7644) for Users and Groups, as Okta and Entra ID send
// it. A SCIM user is a workspace teammate (workspace_users): userName is the
// email. Deprovisioning (DELETE, or active=false) turns the teammate off:
// sessions end at once, their API keys stop working, history stays theirs.
// Groups round-trip with their members; mapping a group to a role waits for
// custom roles.

export const SCIM_USER = "urn:ietf:params:scim:schemas:core:2.0:User";
export const SCIM_GROUP = "urn:ietf:params:scim:schemas:core:2.0:Group";
export const SCIM_LIST = "urn:ietf:params:scim:api:messages:2.0:ListResponse";
export const SCIM_PATCH = "urn:ietf:params:scim:api:messages:2.0:PatchOp";
export const SCIM_ERROR = "urn:ietf:params:scim:api:messages:2.0:Error";

const TOKEN_PREFIX = "crumb_scim_";
const hash = (raw: string) => createHash("sha256").update(raw).digest("hex");

export function newScimToken(): { raw: string; hash: string; prefix: string } {
  const raw = TOKEN_PREFIX + randomBytes(24).toString("base64url");
  return { raw, hash: hash(raw), prefix: raw.slice(0, 16) };
}

export async function resolveScimToken(header: string | null): Promise<Workspace | null> {
  const raw = header?.replace(/^Bearer\s+/i, "").trim();
  if (!raw?.startsWith(TOKEN_PREFIX)) return null;
  const [row] = await db.select({ ws: workspaces, id: scimTokens.id }).from(scimTokens)
    .innerJoin(workspaces, eq(workspaces.id, scimTokens.workspaceId))
    .where(and(eq(scimTokens.tokenHash, hash(raw)), isNull(scimTokens.revokedAt)))
    .limit(1);
  if (!row || !scimEntitled(row.ws)) return null;
  void db.update(scimTokens).set({ lastUsedAt: new Date() }).where(eq(scimTokens.id, row.id)).catch(() => {});
  return row.ws;
}

// ─── users ───────────────────────────────────────────────────
export function userResource(u: WorkspaceUser, slug: string) {
  const [given, ...rest] = u.name.split(" ");
  return {
    schemas: [SCIM_USER],
    id: u.id,
    externalId: u.scimExternalId ?? undefined,
    userName: u.email,
    name: { formatted: u.name, givenName: given ?? "", familyName: rest.join(" ") },
    displayName: u.name,
    emails: [{ value: u.email, type: "work", primary: true }],
    active: !u.deactivatedAt,
    meta: { resourceType: "User", created: u.createdAt.toISOString(), location: `${spUrls(slug).scimBase}/Users/${u.id}` },
  };
}

type UserInput = { userName?: string; email?: string; name?: string; active?: boolean; externalId?: string };

// The fields Crumb keeps, from a SCIM User body (POST or PUT).
export function readUser(body: Record<string, unknown>): UserInput {
  const emails = Array.isArray(body.emails) ? body.emails as Array<{ value?: string; primary?: boolean }> : [];
  const primary = emails.find(e => e.primary)?.value ?? emails[0]?.value;
  const n = (body.name ?? {}) as { givenName?: string; familyName?: string; formatted?: string };
  const name = (typeof body.displayName === "string" && body.displayName) || n.formatted
    || [n.givenName, n.familyName].filter(Boolean).join(" ") || undefined;
  return {
    userName: typeof body.userName === "string" ? body.userName.trim().toLowerCase() : undefined,
    email: primary?.trim().toLowerCase(),
    name: name?.trim(),
    active: typeof body.active === "boolean" ? body.active : body.active === "False" ? false : body.active === "True" ? true : undefined,
    externalId: typeof body.externalId === "string" ? body.externalId : undefined,
  };
}

function initials(name: string): string {
  const p = name.split(/\s+/).filter(Boolean);
  return (p.length >= 2 ? p[0][0] + p[p.length - 1][0] : name.slice(0, 2)).toUpperCase();
}

export async function setActive(ws: Workspace, userId: string, active: boolean): Promise<void> {
  await db.update(workspaceUsers).set({ deactivatedAt: active ? null : new Date() })
    .where(and(eq(workspaceUsers.id, userId), eq(workspaceUsers.workspaceId, ws.id)));
  if (!active) {
    await db.delete(sessions).where(eq(sessions.workspaceUserId, userId));
    await db.update(apiKeys).set({ revokedAt: new Date() })
      .where(and(eq(apiKeys.createdByWorkspaceUserId, userId), isNull(apiKeys.revokedAt)));
  }
}

export async function createUser(ws: Workspace, input: UserInput, role: string): Promise<WorkspaceUser | "conflict" | "invalid"> {
  const email = input.email ?? input.userName;
  if (!email?.includes("@")) return "invalid";
  const name = input.name || email.split("@")[0];
  const [u] = await db.insert(workspaceUsers)
    .values({ workspaceId: ws.id, email, name, role, initials: initials(name), scimExternalId: input.externalId ?? null, deactivatedAt: input.active === false ? new Date() : null })
    .onConflictDoNothing()
    .returning();
  return u ?? "conflict";
}

export async function updateUser(ws: Workspace, user: WorkspaceUser, input: UserInput): Promise<WorkspaceUser> {
  const email = input.email ?? input.userName;
  const patch: Partial<WorkspaceUser> = {};
  if (email && email !== user.email) patch.email = email;
  if (input.name && input.name !== user.name) { patch.name = input.name; patch.initials = initials(input.name); }
  if (input.externalId !== undefined) patch.scimExternalId = input.externalId;
  if (Object.keys(patch).length) await db.update(workspaceUsers).set(patch).where(eq(workspaceUsers.id, user.id));
  if (input.active !== undefined && input.active === !!user.deactivatedAt) await setActive(ws, user.id, input.active);
  const [fresh] = await db.select().from(workspaceUsers).where(eq(workspaceUsers.id, user.id));
  return fresh;
}

// PATCH operations as Okta and Entra send them: a path ("active",
// "name.givenName", 'emails[type eq "work"].value') or a value object.
export function patchToInput(user: WorkspaceUser, ops: Array<{ op?: string; path?: string; value?: unknown }>): UserInput {
  const out: UserInput = {};
  const [given0, ...rest0] = user.name.split(" ");
  let given = given0 ?? "", family = rest0.join(" ");
  const apply = (path: string, v: unknown) => {
    const p = path.toLowerCase();
    if (p === "active") out.active = v === true || v === "True" || v === "true";
    else if (p === "username") out.userName = String(v).toLowerCase();
    else if (p === "externalid") out.externalId = String(v);
    else if (p === "displayname" || p === "name.formatted") out.name = String(v);
    else if (p === "name.givenname") { given = String(v); out.name = `${given} ${family}`.trim(); }
    else if (p === "name.familyname") { family = String(v); out.name = `${given} ${family}`.trim(); }
    else if (p.startsWith("emails")) out.email = String(Array.isArray(v) ? (v[0] as { value?: string })?.value : v).toLowerCase();
  };
  for (const op of ops) {
    if ((op.op ?? "").toLowerCase() === "remove") continue;
    if (op.path) apply(op.path, op.value);
    else if (op.value && typeof op.value === "object") {
      for (const [k, v] of Object.entries(op.value as Record<string, unknown>)) {
        if (k === "name" && v && typeof v === "object") for (const [k2, v2] of Object.entries(v)) apply(`name.${k2}`, v2);
        else apply(k, v);
      }
    }
  }
  return out;
}

export async function findUsers(ws: Workspace, filter: string | null) {
  const m = filter?.match(/^\s*(userName|externalId|emails\.value)\s+eq\s+"([^"]*)"\s*$/i);
  const where = [eq(workspaceUsers.workspaceId, ws.id)];
  if (filter && !m) return null;
  if (m) {
    const v = m[2];
    if (m[1].toLowerCase() === "externalid") where.push(eq(workspaceUsers.scimExternalId, v));
    else where.push(sql`lower(${workspaceUsers.email}) = ${v.toLowerCase()}`);
  }
  return db.select().from(workspaceUsers).where(and(...where)).orderBy(workspaceUsers.createdAt);
}

// ─── groups ──────────────────────────────────────────────────
type GroupRow = typeof scimGroups.$inferSelect;

export function groupResource(g: GroupRow, slug: string, members: Array<{ id: string; email: string }>) {
  return {
    schemas: [SCIM_GROUP],
    id: g.id,
    externalId: g.externalId ?? undefined,
    displayName: g.displayName,
    members: members.map(m => ({ value: m.id, display: m.email, $ref: `${spUrls(slug).scimBase}/Users/${m.id}` })),
    meta: { resourceType: "Group", created: g.createdAt.toISOString(), lastModified: g.updatedAt.toISOString(), location: `${spUrls(slug).scimBase}/Groups/${g.id}` },
  };
}

export function memberIds(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map(m => (m as { value?: string })?.value).filter((x): x is string => typeof x === "string" && /^[0-9a-f-]{36}$/i.test(x));
}

// Member changes from a Group PATCH: add, remove (by path filter or value
// list) and replace.
export function patchMembers(current: string[], ops: Array<{ op?: string; path?: string; value?: unknown }>): { members: string[]; displayName?: string } {
  let members = [...current];
  let displayName: string | undefined;
  for (const op of ops) {
    const kind = (op.op ?? "").toLowerCase();
    const path = op.path ?? "";
    if (path.toLowerCase() === "displayname" || (!path && op.value && typeof op.value === "object" && "displayName" in (op.value as object))) {
      displayName = String(path ? op.value : (op.value as { displayName: unknown }).displayName);
      continue;
    }
    const filtered = path.match(/members\[value eq "([^"]+)"\]/i);
    if (kind === "add") members = [...new Set([...members, ...memberIds(op.value)])];
    else if (kind === "remove") {
      const drop = filtered ? [filtered[1]] : memberIds(op.value);
      members = drop.length ? members.filter(m => !drop.includes(m)) : (path.toLowerCase() === "members" ? [] : members);
    } else if (kind === "replace" && (path.toLowerCase() === "members" || !path)) {
      const v = path ? op.value : (op.value as { members?: unknown })?.members;
      if (v !== undefined) members = memberIds(v);
    }
  }
  return { members, displayName };
}
