import "server-only";
import { and, desc, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import { apiKeys, db, oauthClients, oauthRefreshTokens, workspaceUsers } from "@crumb/db";
import { assistantOf, type Assistant } from "./setup";

/**
 * The AI assistant this person has connected, newest first: one that signed in
 * at /oauth/authorize, else a key that has been used. Null when there is none.
 */
export async function connectedAssistant(userId: string): Promise<Assistant | null> {
  const [app] = await db.select({ name: oauthClients.name, uris: oauthClients.redirectUris })
    .from(oauthRefreshTokens).innerJoin(oauthClients, eq(oauthClients.id, oauthRefreshTokens.clientId))
    .where(and(
      eq(oauthRefreshTokens.workspaceUserId, userId), isNull(oauthClients.workspaceId),
      isNull(oauthRefreshTokens.revokedAt), gt(oauthRefreshTokens.expiresAt, sql`now()`),
    ))
    .orderBy(desc(oauthRefreshTokens.createdAt)).limit(1);
  if (app) return assistantOf(app.name, app.uris);
  const [key] = await db.select({ id: apiKeys.id }).from(apiKeys)
    .where(and(eq(apiKeys.createdByWorkspaceUserId, userId), isNull(apiKeys.oauthClientId), isNull(apiKeys.revokedAt), isNotNull(apiKeys.lastUsedAt))).limit(1);
  return key ? "other" : null;
}

/** Does anyone on the team work with Crumb from an assistant? */
export async function teamHasAssistant(workspaceId: string): Promise<boolean> {
  const [r] = await db.select({
    on: sql<boolean>`EXISTS (
      SELECT 1 FROM ${oauthRefreshTokens} t JOIN ${oauthClients} c ON c.id = t.client_id JOIN ${workspaceUsers} u ON u.id = t.workspace_user_id
      WHERE u.workspace_id = ${workspaceId} AND c.workspace_id IS NULL AND t.revoked_at IS NULL
    ) OR EXISTS (
      SELECT 1 FROM ${apiKeys} k WHERE k.workspace_id = ${workspaceId} AND k.oauth_client_id IS NULL AND k.revoked_at IS NULL AND k.last_used_at IS NOT NULL
    )`,
  }).from(sql`(SELECT 1) one`);
  return !!r?.on;
}
