import type { DiscordConfig } from "@crumb/db";

// Discord community ingest settings (workspaces.discord) with their defaults.
// Client-safe.

export type Discord = {
  guildId: string | null;
  guildName: string | null;
  installedAt: string | null;
  forums: string[];
  channels: string[];
  emoji: string;
  cursors: Record<string, string>;
};

export const DEFAULT_EMOJI = "💡";
const SNOWFLAKE = /^\d{5,25}$/;

// Nothing is read until an admin picks forums or channels.
export function readDiscord(c: DiscordConfig | null | undefined): Discord {
  const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && SNOWFLAKE.test(x)).slice(0, 50) : []);
  const emoji = typeof c?.emoji === "string" ? c.emoji.trim().slice(0, 32) : "";
  return {
    guildId: c?.guildId && SNOWFLAKE.test(c.guildId) ? c.guildId : null,
    guildName: c?.guildName ?? null,
    installedAt: c?.installedAt ?? null,
    forums: ids(c?.forums),
    channels: ids(c?.channels),
    emoji: emoji || DEFAULT_EMOJI,
    cursors: c?.cursors ?? {},
  };
}

// A Discord id carries its creation time: ms since 2015-01-01 in the top bits.
const DISCORD_EPOCH = 1420070400000n;
export const snowflakeTime = (id: string): Date => new Date(Number((BigInt(id) >> 22n) + DISCORD_EPOCH));
export const snowflakeAt = (d: Date): string => ((BigInt(d.getTime()) - DISCORD_EPOCH) << 22n).toString();
export const newerId = (a: string, b: string): boolean => BigInt(a) > BigInt(b);

// A custom emoji is stored as name:id, a standard one as itself.
export function emojiMatches(setting: string, e: { id: string | null; name: string | null }): boolean {
  if (e.id) return setting === `${e.name}:${e.id}` || setting === e.name;
  return setting === e.name;
}
