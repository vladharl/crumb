import { NextResponse, type NextRequest } from "next/server";
import { and, eq, inArray, ne, isNull, sql } from "drizzle-orm";
import { db, scimGroups, ssoConnections, workspaceUsers, type Workspace } from "@crumb/db";
import {
  SCIM_ERROR, SCIM_GROUP, SCIM_LIST, SCIM_USER,
  createUser, findUsers, groupResource, memberIds, patchMembers, patchToInput,
  readUser, resolveScimToken, setActive, updateUser, userResource,
} from "@/ee/lib/sso/scim";
import { spUrls } from "@/ee/lib/sso/connection";
import { applyGroupRoles } from "@/ee/lib/sso/group-roles";
import { recordAudit } from "@/lib/audit";

const SCIM_ACTOR = { type: "system" as const, label: "SCIM" };
const who = (u: { id: string; name: string; email: string }) => ({ type: "member", id: u.id, label: `${u.name} <${u.email}>` });

// Licensed under the Business Source License 1.1 (see ee/LICENSE).
//
// SCIM 2.0 endpoint: /api/scim/v2/{ServiceProviderConfig, ResourceTypes,
// Schemas, Users[/id], Groups[/id]}. Auth is a workspace SCIM token.

export const dynamic = "force-dynamic";

const TYPE = "application/scim+json";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function scim(body: unknown, status = 200) {
  return new NextResponse(body === null ? null : JSON.stringify(body), { status, headers: { "content-type": TYPE } });
}
function err(status: number, detail: string, scimType?: string) {
  return scim({ schemas: [SCIM_ERROR], status: String(status), detail, ...(scimType ? { scimType } : {}) }, status);
}
async function body(req: NextRequest): Promise<Record<string, unknown> | null> {
  try { const b = await req.json(); return b && typeof b === "object" ? b : null; } catch { return null; }
}
function list<T>(all: T[], url: URL) {
  const start = Math.max(1, Number(url.searchParams.get("startIndex")) || 1);
  const count = Math.min(200, Math.max(0, Number(url.searchParams.get("count") ?? 100) || 0));
  const page = all.slice(start - 1, start - 1 + count);
  return { schemas: [SCIM_LIST], totalResults: all.length, startIndex: start, itemsPerPage: page.length, Resources: page };
}

async function getUser(ws: Workspace, id: string) {
  if (!UUID.test(id)) return null;
  const [u] = await db.select().from(workspaceUsers)
    .where(and(eq(workspaceUsers.id, id), eq(workspaceUsers.workspaceId, ws.id)));
  return u ?? null;
}

// SCIM must not lock a workspace out: the last active owner stays on.
async function isLastOwner(ws: Workspace, id: string): Promise<boolean> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(workspaceUsers)
    .where(and(eq(workspaceUsers.workspaceId, ws.id), eq(workspaceUsers.isOwner, true),
      isNull(workspaceUsers.deactivatedAt), ne(workspaceUsers.id, id)));
  const [me] = await db.select({ isOwner: workspaceUsers.isOwner }).from(workspaceUsers).where(eq(workspaceUsers.id, id));
  return !!me?.isOwner && (r?.n ?? 0) === 0;
}

async function groupMembers(ids: string[], ws: Workspace) {
  if (!ids.length) return [];
  return db.select({ id: workspaceUsers.id, email: workspaceUsers.email }).from(workspaceUsers)
    .where(and(eq(workspaceUsers.workspaceId, ws.id), inArray(workspaceUsers.id, ids)));
}
async function validMembers(ids: string[], ws: Workspace) {
  return (await groupMembers(ids, ws)).map(m => m.id);
}
async function getGroup(ws: Workspace, id: string) {
  if (!UUID.test(id)) return null;
  const [g] = await db.select().from(scimGroups).where(and(eq(scimGroups.id, id), eq(scimGroups.workspaceId, ws.id)));
  return g ?? null;
}

function meta(ws: Workspace) {
  const base = spUrls(ws.slug).scimBase;
  return {
    ServiceProviderConfig: {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig"],
      patch: { supported: true }, bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
      filter: { supported: true, maxResults: 200 }, changePassword: { supported: false },
      sort: { supported: false }, etag: { supported: false },
      authenticationSchemes: [{ type: "oauthbearertoken", name: "Bearer token", description: "SCIM token from Settings > SSO and SCIM", primary: true }],
    },
    ResourceTypes: {
      schemas: [SCIM_LIST], totalResults: 2, Resources: [
        { schemas: ["urn:ietf:params:scim:schemas:core:2.0:ResourceType"], id: "User", name: "User", endpoint: "/Users", schema: SCIM_USER, meta: { location: `${base}/ResourceTypes/User` } },
        { schemas: ["urn:ietf:params:scim:schemas:core:2.0:ResourceType"], id: "Group", name: "Group", endpoint: "/Groups", schema: SCIM_GROUP, meta: { location: `${base}/ResourceTypes/Group` } },
      ],
    },
    Schemas: {
      schemas: [SCIM_LIST], totalResults: 2, Resources: [
        { id: SCIM_USER, name: "User", attributes: ["userName", "name", "displayName", "emails", "active", "externalId"].map(name => ({ name })) },
        { id: SCIM_GROUP, name: "Group", attributes: ["displayName", "members", "externalId"].map(name => ({ name })) },
      ],
    },
  } as const;
}

async function handle(req: NextRequest, ctx: { params: Promise<{ path?: string[] }> }) {
  const ws = await resolveScimToken(req.headers.get("authorization"));
  if (!ws) return err(401, "Invalid or revoked SCIM token");
  const [kind, id, extra] = (await ctx.params).path ?? [];
  const method = req.method;
  const url = new URL(req.url);
  const slug = ws.slug;
  if (extra) return err(404, "Not found");

  if (kind === "ServiceProviderConfig" || kind === "ResourceTypes" || kind === "Schemas") {
    return method === "GET" ? scim(meta(ws)[kind]) : err(405, "Method not allowed");
  }

  if (kind === "Users") {
    if (!id) {
      if (method === "GET") {
        const rows = await findUsers(ws, url.searchParams.get("filter"));
        if (!rows) return err(400, "Only eq filters on userName, externalId and emails.value", "invalidFilter");
        return scim(list(rows.map(u => userResource(u, slug)), url));
      }
      if (method === "POST") {
        const b = await body(req);
        if (!b) return err(400, "Invalid JSON", "invalidSyntax");
        const [c] = await db.select({ role: ssoConnections.jitRole }).from(ssoConnections).where(eq(ssoConnections.workspaceId, ws.id));
        const u = await createUser(ws, readUser(b), c?.role ?? "viewer");
        if (u === "invalid") return err(400, "userName must be an email", "invalidValue");
        if (u === "conflict") return err(409, "A teammate with this email exists", "uniqueness");
        await recordAudit(ws.id, { action: "scim.user_created", actor: SCIM_ACTOR, target: who(u), meta: { role: u.role, active: !u.deactivatedAt } });
        return scim(userResource(u, slug), 201);
      }
      return err(405, "Method not allowed");
    }
    const user = await getUser(ws, id);
    if (!user) return err(404, "User not found");
    if (method === "GET") return scim(userResource(user, slug));
    if (method === "DELETE") {
      if (await isLastOwner(ws, user.id)) return err(409, "The last owner can't be turned off", "mutability");
      if (!user.deactivatedAt) {
        await setActive(ws, user.id, false);
        await recordAudit(ws.id, { action: "scim.user_deactivated", actor: SCIM_ACTOR, target: who(user) });
      }
      return scim(null, 204);
    }
    if (method === "PUT" || method === "PATCH") {
      const b = await body(req);
      if (!b) return err(400, "Invalid JSON", "invalidSyntax");
      const input = method === "PUT" ? readUser(b) : patchToInput(user, Array.isArray(b.Operations) ? b.Operations : []);
      if (input.active === false && await isLastOwner(ws, user.id)) return err(409, "The last owner can't be turned off", "mutability");
      try {
        const fresh = await updateUser(ws, user, input);
        if (!!fresh.deactivatedAt !== !!user.deactivatedAt) {
          await recordAudit(ws.id, { action: fresh.deactivatedAt ? "scim.user_deactivated" : "scim.user_reactivated", actor: SCIM_ACTOR, target: who(fresh) });
          if (!fresh.deactivatedAt) await applyGroupRoles(ws.id, [fresh.id]);
        }
        const [after] = await db.select().from(workspaceUsers).where(eq(workspaceUsers.id, fresh.id));
        return scim(userResource(after ?? fresh, slug));
      } catch {
        return err(409, "A teammate with this email exists", "uniqueness");
      }
    }
    return err(405, "Method not allowed");
  }

  if (kind === "Groups") {
    if (!id) {
      if (method === "GET") {
        const f = url.searchParams.get("filter");
        const m = f?.match(/^\s*displayName\s+eq\s+"([^"]*)"\s*$/i);
        if (f && !m) return err(400, "Only displayName eq filters", "invalidFilter");
        const rows = await db.select().from(scimGroups)
          .where(and(eq(scimGroups.workspaceId, ws.id), ...(m ? [eq(scimGroups.displayName, m[1])] : [])))
          .orderBy(scimGroups.createdAt);
        const out = await Promise.all(rows.map(async g => groupResource(g, slug, await groupMembers(g.memberIds, ws))));
        return scim(list(out, url));
      }
      if (method === "POST") {
        const b = await body(req);
        if (!b || typeof b.displayName !== "string" || !b.displayName.trim()) return err(400, "displayName is required", "invalidValue");
        const ids = await validMembers(memberIds(b.members), ws);
        const [g] = await db.insert(scimGroups).values({
          workspaceId: ws.id, displayName: b.displayName.trim(),
          externalId: typeof b.externalId === "string" ? b.externalId : null, memberIds: ids,
        }).returning();
        return scim(groupResource(g, slug, await groupMembers(ids, ws)), 201);
      }
      return err(405, "Method not allowed");
    }
    const g = await getGroup(ws, id);
    if (!g) return err(404, "Group not found");
    if (method === "GET") return scim(groupResource(g, slug, await groupMembers(g.memberIds, ws)));
    if (method === "DELETE") {
      await db.delete(scimGroups).where(eq(scimGroups.id, g.id));
      if (g.roleKey) await applyGroupRoles(ws.id, g.memberIds);
      return scim(null, 204);
    }
    if (method === "PUT" || method === "PATCH") {
      const b = await body(req);
      if (!b) return err(400, "Invalid JSON", "invalidSyntax");
      let next: { members: string[]; displayName?: string };
      if (method === "PUT") next = { members: memberIds(b.members), displayName: typeof b.displayName === "string" ? b.displayName : undefined };
      else next = patchMembers(g.memberIds, Array.isArray(b.Operations) ? b.Operations : []);
      const ids = await validMembers(next.members, ws);
      const [fresh] = await db.update(scimGroups)
        .set({ memberIds: ids, displayName: next.displayName?.trim() || g.displayName, updatedAt: new Date() })
        .where(eq(scimGroups.id, g.id)).returning();
      if (g.roleKey) await applyGroupRoles(ws.id, [...new Set([...g.memberIds, ...ids])]);
      return scim(groupResource(fresh, slug, await groupMembers(ids, ws)));
    }
    return err(405, "Method not allowed");
  }

  return err(404, "Not found");
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
