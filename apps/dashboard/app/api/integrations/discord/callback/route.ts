import { eq } from "drizzle-orm";
import { db, workspaces } from "@crumb/db";
import { redirectToSettings, verifyCallback } from "@/lib/integrations/callback";
import { callbackUrlFromRequest } from "@/lib/integrations/callback-url";
import { DISCORD_REDIRECT_URL, exchangeDiscordCode, registerDiscordCommand, workspaceForGuild } from "@/lib/integrations/discord";
import { readDiscord } from "@/lib/integrations/discord-config";
import { withoutAlert } from "@/lib/integrations/revoke";
import { log } from "@/lib/log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Discord sends the admin here after they add the Crumb bot to a server.
// Exchanging the code confirms which server it was; the user token is
// dropped. One server belongs to one workspace.

const back = (req: Request, slug: string, err?: unknown) => redirectToSettings(req, "discord", slug, err);

export async function GET(req: Request) {
  const url = new URL(req.url);
  const error = url.searchParams.get("error");
  if (error) return back(req, `error_${encodeURIComponent(error)}`);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) return back(req, "error_missing_params");

  const v = await verifyCallback(req, "discord", state);
  if (!v.ok) return v.redirect;

  let guild: { id: string; name: string } | null;
  try {
    ({ guild } = await exchangeDiscordCode(code, callbackUrlFromRequest("discord", DISCORD_REDIRECT_URL(), req)));
  } catch (err) {
    log.error("discord code exchange failed", { scope: "crumb/discord", err });
    return back(req, "error_exchange_failed", err);
  }
  if (!guild) return back(req, "error_missing_params");

  const owner = await workspaceForGuild(guild.id);
  if (owner && owner.id !== v.workspaceId) return back(req, "error_install_taken");

  try {
    await registerDiscordCommand();
  } catch (err) {
    // Non-fatal: forums and reactions still work without the message action.
    log.warn("discord command registration failed", { scope: "crumb/discord", err: String(err) });
  }

  const [ws] = await db.select({ discord: workspaces.discord }).from(workspaces).where(eq(workspaces.id, v.workspaceId)).limit(1);
  if (!ws) return back(req, "error_workspace_gone");
  const before = readDiscord(ws.discord);
  // Reconnecting the same server keeps its channel choices.
  const keep = before.guildId === guild.id ? ws.discord : {};
  await db.update(workspaces).set({
    discord: { ...keep, guildId: guild.id, guildName: guild.name, installedAt: new Date().toISOString() },
    integrationAlerts: withoutAlert("discord"),
  }).where(eq(workspaces.id, v.workspaceId));

  return back(req, "connected");
}
