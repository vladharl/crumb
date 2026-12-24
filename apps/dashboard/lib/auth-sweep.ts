import "server-only";
import { and, isNotNull, lt } from "drizzle-orm";
import { apiKeys, db, magicTokens, oauthCodes, oauthRefreshTokens, sessions } from "@crumb/db";

/**
 * Sign-ins, sign-in links and app tokens that ended a while ago, so these
 * tables hold what is in use. Links and app codes stay a day, app tokens a
 * month: until then a second use gets the right message. Run by the sweep cron.
 */
export async function pruneExpiredAuth(): Promise<{ sessions: number; links: number; tokens: number }> {
  const now = Date.now();
  const day = new Date(now - 86_400_000), month = new Date(now - 30 * 86_400_000);
  const s = await db.delete(sessions).where(lt(sessions.expiresAt, new Date(now)));
  const l = await db.delete(magicTokens).where(lt(magicTokens.expiresAt, day));
  await db.delete(oauthCodes).where(lt(oauthCodes.expiresAt, day));
  const r = await db.delete(oauthRefreshTokens).where(lt(oauthRefreshTokens.expiresAt, month));
  // Access tokens only: a key made on the API keys page never expires.
  const k = await db.delete(apiKeys).where(and(isNotNull(apiKeys.oauthClientId), lt(apiKeys.expiresAt, month)));
  return { sessions: s.count, links: l.count, tokens: r.count + k.count };
}
