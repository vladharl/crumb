import { and, eq } from "drizzle-orm";
import { db, integrationConnections, workspaces } from "@crumb/db";
import { integrationsAllowed } from "@/lib/entitlements";
import { redirectToSettings, verifyCallback } from "@/lib/integrations/callback";
import { callbackUrlFromRequest } from "@/lib/integrations/callback-url";
import { upsertConnection } from "@/lib/integrations/feedback/connections";
import { takesConnection } from "@/lib/integrations/feedback/in-use";
import { syncFeedbackSource } from "@/lib/integrations/feedback/sync";
import { lookbackStart } from "@/lib/integrations/feedback/types";
import { exchangeZendeskCode, isZendeskAdmin, readZendeskState, zendeskRedirectOverride, zendeskSignInReady } from "@/lib/integrations/feedback/zendesk-oauth";
import { log } from "@/lib/log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Zendesk redirects here after consent. Same shape as the HubSpot callback:
// verify the state, exchange the code, save the sealed tokens, then start the
// first sync after the redirect. The code lasts 120 seconds.
export async function GET(req: Request) {
  const back = (slug: string, err?: unknown) => redirectToSettings(req, "zendesk", slug, err);
  const params = new URL(req.url).searchParams;
  const error = params.get("error");
  if (error) return back(`error_${encodeURIComponent(error)}`);
  const code = params.get("code");
  const state = params.get("state");
  if (!code || !state) return back("error_missing_params");

  const v = await verifyCallback(req, "zendesk", state);
  if (!v.ok) return v.redirect;
  const from = readZendeskState(v.data);
  if (!from) return back("error_bad_state");

  const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, v.workspaceId)).limit(1);
  if (!ws) return back("error_workspace_gone");
  if (!integrationsAllowed(ws) || !zendeskSignInReady()) return back("error_exchange_failed");
  if (!(await takesConnection(ws.id, "zendesk"))) return back("error_not_offered");

  let tokens;
  try {
    tokens = await exchangeZendeskCode(from.sub, code, callbackUrlFromRequest("zendesk", zendeskRedirectOverride(), req));
    if (!(await isZendeskAdmin(from.sub, tokens.accessToken))) return back("error_not_admin");
  } catch (err) {
    log.error("zendesk code exchange failed", { scope: "crumb/zendesk", err });
    return back("error_exchange_failed", err);
  }

  await upsertConnection(ws.id, "zendesk", {
    accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, tokenExpiresAt: tokens.expiresAt,
    config: { subdomain: from.sub, oauth: true },
  }, lookbackStart(from.days).toISOString());

  const [conn] = await db.select().from(integrationConnections)
    .where(and(eq(integrationConnections.workspaceId, ws.id), eq(integrationConnections.provider, "zendesk"))).limit(1);
  if (conn) {
    void syncFeedbackSource(ws, conn).catch(err => log.error("zendesk first sync failed", { scope: "crumb/zendesk", err }));
  }
  return back("connected");
}
