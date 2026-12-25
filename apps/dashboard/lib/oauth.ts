import "server-only";
import { hasAccess } from "./permissions-db";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import { db, apiKeys, oauthClients, oauthCodes, oauthRefreshTokens, workspaceUsers, type WorkspaceUser } from "@crumb/db";
import { hashKey, newApiKey } from "./api-keys";
import { normalizeScopes, type Scope } from "./api-scopes";
import { recordAudit } from "./audit";
import { ACCESS_TTL_S, CODE_TTL_S, REFRESH_TTL_S, pkceMatches, redirectAllowed } from "./oauth-core";

// OAuth 2.0 for third-party apps: an admin registers the app, a teammate
// grants it access on /oauth/authorize, and the app trades the code for a
// one-hour access token (an api_keys row, so the REST API, MCP and every
// scope and role check treat it like any key) and a 90-day refresh token
// that rotates on each use.

const token = (prefix: string) => prefix + randomBytes(32).toString("base64url");
const at = (s: number) => new Date(Date.now() + s * 1000);

export type OAuthClient = typeof oauthClients.$inferSelect;

/** Register an app. The secret is shown once, like an API key. */
export async function createClient(workspaceId: string, by: string, name: string, redirectUris: string[]) {
  const clientId = token("crumb_ci_").slice(0, 40);
  const secret = token("crumb_cs_");
  const [row] = await db.insert(oauthClients).values({
    workspaceId, name, clientId, secretHash: hashKey(secret), redirectUris, createdByWorkspaceUserId: by,
  }).returning();
  return { client: row!, secret };
}

/**
 * An AI app registers itself (RFC 7591), with no workspace. /oauth/authorize
 * insists on PKCE for it, so its secret (sent only if it asked) is an extra. Registrations that no one ever
 * approved are dropped after a day, so the open endpoint can't fill the table.
 */
export async function registerSharedClient(name: string, redirectUris: string[]): Promise<{ client: OAuthClient; secret: string }> {
  const secret = token("crumb_cs_");
  await db.delete(oauthClients).where(and(
    isNull(oauthClients.workspaceId),
    sql`${oauthClients.createdAt} < now() - interval '1 day'`,
    sql`NOT EXISTS (SELECT 1 FROM oauth_refresh_tokens r WHERE r.client_id = ${oauthClients.id})`,
  ));
  const [row] = await db.insert(oauthClients).values({
    workspaceId: null, name, clientId: token("crumb_ci_").slice(0, 40), secretHash: hashKey(secret), redirectUris,
  }).returning();
  return { client: row!, secret };
}

/** A live client by its public client_id. */
export async function findClient(clientId: string): Promise<OAuthClient | null> {
  const [c] = await db.select().from(oauthClients)
    .where(and(eq(oauthClients.clientId, clientId), isNull(oauthClients.revokedAt))).limit(1);
  return c ?? null;
}

/** Remove an app: its codes, refresh tokens and access tokens go with it. */
export async function deleteClient(workspaceId: string, id: string): Promise<OAuthClient | null> {
  const [c] = await db.delete(oauthClients)
    .where(and(eq(oauthClients.id, id), eq(oauthClients.workspaceId, workspaceId))).returning();
  return c ?? null;
}

/** The teammate approved: store a one-time code for the app to redeem. */
export async function issueCode(client: OAuthClient, user: WorkspaceUser, scopes: Scope[], redirectUri: string, codeChallenge: string | null): Promise<string> {
  const code = token("crumb_ac_");
  await db.insert(oauthCodes).values({
    codeHash: hashKey(code), clientId: client.id, workspaceUserId: user.id, scopes, redirectUri,
    codeChallenge, expiresAt: at(CODE_TTL_S),
  });
  await recordAudit(user.workspaceId, {
    action: "oauth.granted", actor: { type: "user", id: user.id, label: user.name ?? user.email },
    target: { type: "oauth_app", id: client.id, label: client.name }, meta: { scopes },
  });
  return code;
}

export type TokenResult =
  | { ok: true; access_token: string; token_type: "Bearer"; expires_in: number; refresh_token: string; scope: string }
  | { ok: false; error: "invalid_client" | "invalid_grant" | "invalid_request" | "unsupported_grant_type"; description?: string };

/** Client auth: the secret, or for a public client, PKCE alone. */
function secretOk(client: OAuthClient, secret: string | null): boolean {
  if (!secret) return false;
  const a = Buffer.from(hashKey(secret));
  const b = Buffer.from(client.secretHash);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** `since` is when the person signed in: a refresh keeps it, so the lists show that and not the last hour. */
async function mint(client: OAuthClient, userId: string, scopes: Scope[], since?: Date): Promise<TokenResult> {
  // The teammate must still be in the workspace. The token belongs to theirs.
  const [u] = await db.select({ id: workspaceUsers.id, workspaceId: workspaceUsers.workspaceId }).from(workspaceUsers)
    .where(and(eq(workspaceUsers.id, userId), hasAccess(), client.workspaceId ? eq(workspaceUsers.workspaceId, client.workspaceId) : undefined)).limit(1);
  if (!u) return { ok: false, error: "invalid_grant", description: "The user is no longer in the workspace." };
  const k = newApiKey();
  await db.insert(apiKeys).values({
    workspaceId: u.workspaceId, createdByWorkspaceUserId: userId, name: client.name,
    tokenHash: k.hash, prefix: k.prefix, scopes, oauthClientId: client.id, expiresAt: at(ACCESS_TTL_S),
  });
  const refresh = token("crumb_rt_");
  await db.insert(oauthRefreshTokens).values({
    tokenHash: hashKey(refresh), clientId: client.id, workspaceUserId: userId, scopes, expiresAt: at(REFRESH_TTL_S), createdAt: since,
  });
  return { ok: true, access_token: k.raw, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: refresh, scope: scopes.join(" ") };
}

/** grant_type=authorization_code */
export async function redeemCode(p: { clientId: string; secret: string | null; code: string; redirectUri: string; verifier: string | null }): Promise<TokenResult> {
  const client = await findClient(p.clientId);
  if (!client) return { ok: false, error: "invalid_client" };
  // Mark the code used in the same statement that reads it, so it works once.
  const [code] = await db.update(oauthCodes).set({ usedAt: new Date() })
    .where(and(
      eq(oauthCodes.codeHash, hashKey(p.code)), eq(oauthCodes.clientId, client.id),
      isNull(oauthCodes.usedAt), gt(oauthCodes.expiresAt, sql`now()`),
    )).returning();
  if (!code) return { ok: false, error: "invalid_grant", description: "The code is unknown, used or expired." };
  if (code.redirectUri !== p.redirectUri || !redirectAllowed(client.redirectUris, p.redirectUri)) {
    return { ok: false, error: "invalid_grant", description: "redirect_uri does not match." };
  }
  if (code.codeChallenge) {
    if (!p.verifier || !pkceMatches(p.verifier, code.codeChallenge)) return { ok: false, error: "invalid_grant", description: "code_verifier does not match." };
  } else if (!secretOk(client, p.secret)) {
    return { ok: false, error: "invalid_client" };
  }
  if (p.secret && !secretOk(client, p.secret)) return { ok: false, error: "invalid_client" };
  return mint(client, code.workspaceUserId, normalizeScopes(code.scopes));
}

/** grant_type=refresh_token. The old refresh token stops working. */
export async function redeemRefresh(p: { clientId: string; secret: string | null; refreshToken: string }): Promise<TokenResult> {
  const client = await findClient(p.clientId);
  if (!client) return { ok: false, error: "invalid_client" };
  if (p.secret && !secretOk(client, p.secret)) return { ok: false, error: "invalid_client" };
  const [rt] = await db.update(oauthRefreshTokens).set({ revokedAt: new Date() })
    .where(and(
      eq(oauthRefreshTokens.tokenHash, hashKey(p.refreshToken)), eq(oauthRefreshTokens.clientId, client.id),
      isNull(oauthRefreshTokens.revokedAt), gt(oauthRefreshTokens.expiresAt, sql`now()`),
    )).returning();
  if (!rt) return { ok: false, error: "invalid_grant", description: "The refresh token is unknown, used or expired." };
  return mint(client, rt.workspaceUserId, normalizeScopes(rt.scopes), rt.createdAt);
}

/** RFC 7009: revoke a token the app holds. Unknown tokens are not an error. */
export async function revokeToken(clientId: string, raw: string): Promise<void> {
  const client = await findClient(clientId);
  if (!client) return;
  const h = hashKey(raw);
  await db.update(oauthRefreshTokens).set({ revokedAt: new Date() })
    .where(and(eq(oauthRefreshTokens.tokenHash, h), eq(oauthRefreshTokens.clientId, client.id)));
  await db.update(apiKeys).set({ revokedAt: new Date() })
    .where(and(eq(apiKeys.tokenHash, h), eq(apiKeys.oauthClientId, client.id)));
}

/** A teammate disconnects an app: every token it holds for them stops. */
export async function disconnect(workspaceId: string, clientId: string, userId: string): Promise<void> {
  // A shared client serves many workspaces, so check whose teammate this is.
  const [u] = await db.select({ id: workspaceUsers.id }).from(workspaceUsers)
    .where(and(eq(workspaceUsers.id, userId), eq(workspaceUsers.workspaceId, workspaceId))).limit(1);
  if (!u) return;
  await db.update(oauthRefreshTokens).set({ revokedAt: new Date() })
    .where(and(eq(oauthRefreshTokens.clientId, clientId), eq(oauthRefreshTokens.workspaceUserId, userId), isNull(oauthRefreshTokens.revokedAt)));
  await db.update(apiKeys).set({ revokedAt: new Date() })
    .where(and(eq(apiKeys.workspaceId, workspaceId), eq(apiKeys.oauthClientId, clientId), eq(apiKeys.createdByWorkspaceUserId, userId), isNull(apiKeys.revokedAt)));
}

/** Apps holding a live refresh token, per teammate, for the settings list. */
export async function listGrants(workspaceId: string) {
  return db.select({
    clientId: oauthClients.id, app: oauthClients.name, shared: sql<boolean>`${oauthClients.workspaceId} IS NULL`, userId: workspaceUsers.id, user: workspaceUsers.name,
    scopes: oauthRefreshTokens.scopes, since: sql<Date>`min(${oauthRefreshTokens.createdAt})`,
  }).from(oauthRefreshTokens)
    .innerJoin(oauthClients, eq(oauthClients.id, oauthRefreshTokens.clientId))
    .innerJoin(workspaceUsers, eq(workspaceUsers.id, oauthRefreshTokens.workspaceUserId))
    .where(and(eq(workspaceUsers.workspaceId, workspaceId), or(isNull(oauthClients.workspaceId), eq(oauthClients.workspaceId, workspaceId)), isNull(oauthRefreshTokens.revokedAt), gt(oauthRefreshTokens.expiresAt, sql`now()`)))
    .groupBy(oauthClients.id, oauthClients.name, oauthClients.workspaceId, workspaceUsers.id, workspaceUsers.name, oauthRefreshTokens.scopes);
}
