"use server";

import { connectStarted } from "@/lib/integrations/connect-log";
import { may } from "@/lib/permissions";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db, workspaces } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { integrationsAllowed } from "@/lib/entitlements";
import { callbackUrlFromHeaders } from "@/lib/integrations/callback-url";
import { buildDiscordInstallUrl, discordConfigured, DISCORD_REDIRECT_URL, listGuildChannels } from "@/lib/integrations/discord";
import { readDiscord, snowflakeAt } from "@/lib/integrations/discord-config";

type Result = { ok: true } | { ok: false; error: string };

export async function startDiscordInstall(): Promise<{ ok: false; error: string }> {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "connections.manage")) return { ok: false, error: "forbidden" };
  if (!integrationsAllowed(workspace)) return { ok: false, error: "plan_required" };
  if (!discordConfigured()) return { ok: false, error: "discord_not_configured" };
  let cb: string;
  try {
    cb = await callbackUrlFromHeaders("discord", DISCORD_REDIRECT_URL());
  } catch {
    return { ok: false, error: "cannot_resolve_host" };
  }
  await connectStarted(workspace.id, user, "discord");
  redirect(buildDiscordInstallUrl(workspace.id, cb));
}

export async function disconnectDiscord(): Promise<Result> {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "connections.manage") || isDemo(workspace)) return { ok: false, error: "Your role can't change this." };
  await db.update(workspaces).set({ discord: null }).where(eq(workspaces.id, workspace.id));
  revalidatePath("/settings", "layout");
  return { ok: true };
}

export type ChannelOption = { value: string; label: string };

export async function listDiscordChannels(): Promise<{ ok: true; forums: ChannelOption[]; channels: ChannelOption[] } | { ok: false; error: string }> {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "connections.manage")) return { ok: false, error: "Your role can't change this." };
  const cfg = readDiscord(workspace.discord);
  if (!cfg.guildId) return { ok: false, error: "Connect Discord first." };
  try {
    const r = await listGuildChannels(cfg.guildId);
    const opt = (c: { id: string; name: string }) => ({ value: c.id, label: `#${c.name}` });
    return { ok: true, forums: r.forums.map(opt), channels: r.channels.map(opt) };
  } catch {
    return { ok: false, error: "Couldn't load channels from Discord. Check the Crumb bot is still in the server." };
  }
}

export async function saveDiscord(input: { forums: string[]; channels: string[]; emoji: string }): Promise<Result> {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "connections.manage") || isDemo(workspace)) return { ok: false, error: "Your role can't change this." };
  const before = readDiscord(workspace.discord);
  if (!before.guildId) return { ok: false, error: "Connect Discord first." };
  const now = snowflakeAt(new Date());
  const next = readDiscord({
    ...workspace.discord,
    forums: input.forums,
    channels: input.channels,
    emoji: input.emoji,
    // A forum added now starts from now, so its back catalogue isn't pulled in.
    cursors: Object.fromEntries(input.forums.map(f => [f, before.cursors[f] ?? now])),
  });
  await db.update(workspaces).set({ discord: { ...workspace.discord, forums: next.forums, channels: next.channels, emoji: next.emoji, cursors: next.cursors } })
    .where(eq(workspaces.id, workspace.id));
  revalidatePath("/settings", "layout");
  return { ok: true };
}
