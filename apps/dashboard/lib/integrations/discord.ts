import "server-only";
import { createPublicKey, verify } from "node:crypto";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { db, workspaces, type Workspace } from "@crumb/db";
import { ingestRecord, type IngestOutcome } from "@/lib/feedback/ingest";
import type { FeedbackRecord } from "@/lib/integrations/feedback/types";
import { COMMUNITY_ACCOUNT } from "@/lib/portal/server";
import { integrationsAllowed } from "@/lib/entitlements";
import { log } from "@/lib/log";
import { signState } from "./state";
import { emojiMatches, newerId, readDiscord, snowflakeAt, type Discord } from "./discord-config";

// Discord community ingest. A bot added to the team's server reads:
//   - forum channels the admin picks: every new post comes in;
//   - text channels the admin picks: messages that get the capture reaction
//     (💡 by default) come in;
//   - anywhere: the "File in Crumb" message action files one message now.
// Everything goes through the same decision engine as the support connectors
// (lib/feedback/ingest), so posts are deduped against what's already there.
// The pull runs on the hourly feedback-sync cron; the message action answers
// on the interactions endpoint (app/api/integrations/discord/interactions).
//
// Reading message text over REST needs the Message Content intent, which is
// a switch in the Discord Developer Portal (and a review past 100 servers).
// The message action gets the full message without it.

const API = "https://discord.com/api/v10";
const SOURCE = "discord" as const;
const LOOKBACK_DAYS = 7;
export const COMMAND_NAME = "File in Crumb";

// View Channels (1 << 10) + Read Message History (1 << 16).
export const BOT_PERMISSIONS = String((1 << 10) + (1 << 16));
// Manage Messages (1 << 13): the action shows for moderators until a server
// admin changes it under Server Settings, Integrations.
const COMMAND_PERMISSIONS = String(1 << 13);

const env = (k: string) => process.env[k]?.trim() || null;
export const DISCORD_REDIRECT_URL = () => env("DISCORD_REDIRECT_URL");

export function discordConfigured(): boolean {
  return !!(env("DISCORD_APPLICATION_ID") && env("DISCORD_CLIENT_SECRET") && env("DISCORD_BOT_TOKEN") && env("DISCORD_PUBLIC_KEY"));
}

export function buildDiscordInstallUrl(workspaceId: string, redirectUri: string): string {
  const q = new URLSearchParams({
    client_id: env("DISCORD_APPLICATION_ID") ?? "",
    scope: "bot applications.commands",
    permissions: BOT_PERMISSIONS,
    response_type: "code",
    redirect_uri: redirectUri,
    integration_type: "0",
    state: signState("discord", workspaceId),
  });
  return `https://discord.com/oauth2/authorize?${q}`;
}

// The bot authorization's code exchange. Discord returns the server the bot
// was added to with the token; the user token itself isn't kept.
export async function exchangeDiscordCode(code: string, redirectUri: string): Promise<{ guild: { id: string; name: string } | null }> {
  const r = await fetch(`${API}/oauth2/token`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: `Basic ${Buffer.from(`${env("DISCORD_APPLICATION_ID")}:${env("DISCORD_CLIENT_SECRET")}`).toString("base64")}`,
    },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri }),
  });
  if (!r.ok) throw new Error(`discord_exchange_failed: ${r.status}`);
  const j = (await r.json()) as { guild?: { id: string; name: string } };
  return { guild: j.guild ? { id: j.guild.id, name: j.guild.name } : null };
}

export async function discordApi(path: string, init: RequestInit = {}, retry = true): Promise<Response> {
  const r = await fetch(`${API}${path}`, {
    ...init,
    headers: { authorization: `Bot ${env("DISCORD_BOT_TOKEN")}`, "user-agent": "Crumb (https://crumb.localhostlabs.net, 1)", ...init.headers },
  });
  if (r.status === 429 && retry) {
    const wait = Math.min(Number((await r.json().catch(() => ({}))).retry_after ?? 1), 10);
    await new Promise(res => setTimeout(res, wait * 1000));
    return discordApi(path, init, false);
  }
  return r;
}

async function json<T>(path: string): Promise<T> {
  const r = await discordApi(path);
  if (!r.ok) throw new Error(`discord ${path.split("?")[0]} failed: ${r.status}`);
  return (await r.json()) as T;
}

// The message action. Creating a command with an existing name replaces it,
// so this is safe on every install.
export async function registerDiscordCommand(): Promise<void> {
  const r = await discordApi(`/applications/${env("DISCORD_APPLICATION_ID")}/commands`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: COMMAND_NAME, type: 3, default_member_permissions: COMMAND_PERMISSIONS, contexts: [0] }),
  });
  if (!r.ok) throw new Error(`discord_command_failed: ${r.status}`);
}

export type DiscordChannel = { id: string; name: string; type: number; parent_id?: string | null };
export const CHANNEL_TEXT = 0, CHANNEL_ANNOUNCEMENT = 5, CHANNEL_FORUM = 15;

export async function listGuildChannels(guildId: string): Promise<{ forums: DiscordChannel[]; channels: DiscordChannel[] }> {
  const all = await json<DiscordChannel[]>(`/guilds/${guildId}/channels`);
  const byName = (a: DiscordChannel, b: DiscordChannel) => a.name.localeCompare(b.name);
  return {
    forums: all.filter(c => c.type === CHANNEL_FORUM).sort(byName),
    channels: all.filter(c => c.type === CHANNEL_TEXT || c.type === CHANNEL_ANNOUNCEMENT).sort(byName),
  };
}

// ─── records ─────────────────────────────────────────────────

export type DiscordMessage = {
  id: string;
  channel_id: string;
  content: string;
  timestamp: string;
  author: { id: string; username: string; global_name?: string | null; bot?: boolean };
  webhook_id?: string;
  reactions?: Array<{ count: number; emoji: { id: string | null; name: string | null } }>;
  attachments?: Array<{ url: string; filename: string }>;
};

// A reserved .invalid address (like Slack's x@slack.invalid): one stable
// identity per Discord user that never reaches a mailbox.
export const discordEmail = (userId: string) => `${userId}@discord.invalid`;

export const messageUrl = (guildId: string, m: Pick<DiscordMessage, "id" | "channel_id">) =>
  `https://discord.com/channels/${guildId}/${m.channel_id}/${m.id}`;

// Should this message come in? Pure, so the pull and the action agree.
export function wantedMessage(m: DiscordMessage): boolean {
  if (m.author.bot || m.webhook_id) return false;
  return m.content.trim().length > 0;
}

export function reacted(m: DiscordMessage, emoji: string): boolean {
  return (m.reactions ?? []).some(r => r.count > 0 && emojiMatches(emoji, r.emoji));
}

// A forum post's starter message has the thread's id, so a post filed by the
// action and the same post pulled from the forum share one key.
export function toRecord(
  guildId: string,
  m: DiscordMessage,
  ctx: { title?: string | null; channelName?: string | null; filedBy?: string | null; via: "forum" | "reaction" | "action" },
): FeedbackRecord {
  const files = m.attachments?.length ? `\n\n${m.attachments.map(a => a.url).join("\n")}` : "";
  return {
    externalId: `msg:${m.id}`,
    authorEmail: discordEmail(m.author.id),
    authorName: m.author.global_name || m.author.username,
    subject: ctx.title ?? null,
    text: `${m.content.trim()}${files}`,
    url: messageUrl(guildId, m),
    occurredAt: new Date(m.timestamp),
    raw: { guildId, channelId: m.channel_id, channel: ctx.channelName ?? null, via: ctx.via, filedBy: ctx.filedBy ?? null },
    accountName: COMMUNITY_ACCOUNT,
  };
}

export async function workspaceForGuild(guildId: string): Promise<Workspace | null> {
  const [ws] = await db.select().from(workspaces).where(sql`${workspaces.discord}->>'guildId' = ${guildId}`).limit(1);
  return ws ?? null;
}

// ─── the message action ──────────────────────────────────────

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

// Discord signs every interaction; an endpoint that accepts a bad signature
// is refused when the URL is saved in the Developer Portal.
export function verifyDiscordSignature(publicKeyHex: string, signatureHex: string, timestamp: string, body: string): boolean {
  try {
    const key = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(publicKeyHex, "hex")]), format: "der", type: "spki" });
    return verify(null, Buffer.from(timestamp + body), key, Buffer.from(signatureHex, "hex"));
  } catch {
    return false;
  }
}

export type Interaction = {
  type: number;
  token: string;
  application_id: string;
  guild_id?: string;
  member?: { user: { id: string; username: string; global_name?: string | null } };
  data?: { name: string; type: number; target_id?: string; resolved?: { messages?: Record<string, DiscordMessage> } };
};

export function outcomeText(o: IngestOutcome): string {
  if (o.promoted + o.attached + o.held + o.dropped === 0) return o.skipped ? "Already in Crumb." : "Crumb couldn't file that message.";
  if (o.promoted + o.attached === 0 && o.held === 0) return "Crumb didn't find a request in that message.";
  if (o.promoted + o.attached === 0) return "Sent to Crumb. Your team will review it.";
  return "Filed in Crumb.";
}

export async function fileFromAction(ws: Workspace, i: Interaction): Promise<string> {
  const m = i.data?.target_id ? i.data.resolved?.messages?.[i.data.target_id] : undefined;
  if (!m || !i.guild_id) return "Crumb couldn't read that message.";
  if (m.author.bot || m.webhook_id) return "Crumb doesn't file messages from bots.";
  if (!m.content.trim() && !m.attachments?.length) return "That message has no text to file.";
  if (!integrationsAllowed(ws)) return "Crumb's Discord connection is paused for this server.";
  const filer = i.member?.user;
  const outcome = await ingestRecord(ws, SOURCE, toRecord(i.guild_id, m, { via: "action", filedBy: filer ? filer.global_name || filer.username : null }));
  return outcomeText(outcome);
}

export async function editActionReply(applicationId: string, token: string, content: string): Promise<void> {
  await fetch(`${API}/webhooks/${applicationId}/${token}/messages/@original`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ content }),
  }).catch(err => log.warn("discord: reply edit failed", { scope: "crumb/discord", err: String(err) }));
}

// ─── hourly pull ─────────────────────────────────────────────

type Thread = DiscordChannel & { owner_id?: string };

async function forumPosts(guildId: string, forum: string, after: string): Promise<Thread[]> {
  const active = await json<{ threads: Thread[] }>(`/guilds/${guildId}/threads/active`);
  const archived = await json<{ threads: Thread[] }>(`/channels/${forum}/threads/archived/public?limit=50`).catch(() => ({ threads: [] as Thread[] }));
  const seen = new Map<string, Thread>();
  for (const t of [...active.threads, ...archived.threads]) {
    if (t.parent_id === forum && newerId(t.id, after)) seen.set(t.id, t);
  }
  return [...seen.values()].sort((a, b) => (newerId(a.id, b.id) ? 1 : -1));
}

async function reactedMessages(channel: string, emoji: string, since: string): Promise<DiscordMessage[]> {
  const out: DiscordMessage[] = [];
  let before: string | null = null;
  for (let page = 0; page < 5; page++) {
    const q: URLSearchParams = new URLSearchParams({ limit: "100", ...(before ? { before } : {}) });
    const batch: DiscordMessage[] = await json<DiscordMessage[]>(`/channels/${channel}/messages?${q}`);
    for (const m of batch) if (newerId(m.id, since) && reacted(m, emoji)) out.push(m);
    const last: DiscordMessage | undefined = batch[batch.length - 1];
    if (batch.length < 100 || !last || !newerId(last.id, since)) break;
    before = last.id;
  }
  return out.reverse();
}

async function sweepWorkspace(ws: Workspace, cfg: Discord & { guildId: string }): Promise<number> {
  let ingested = 0;
  const weekAgo = snowflakeAt(new Date(Date.now() - LOOKBACK_DAYS * 86400_000));
  const cursors = { ...cfg.cursors };
  const names = await listGuildChannels(cfg.guildId).then(
    r => new Map([...r.forums, ...r.channels].map(c => [c.id, c.name])),
    () => new Map<string, string>(),
  );
  for (const forum of cfg.forums) {
    try {
      for (const t of await forumPosts(cfg.guildId, forum, cursors[forum] ?? weekAgo)) {
        const r = await discordApi(`/channels/${t.id}/messages/${t.id}`);
        if (r.ok) {
          const m = (await r.json()) as DiscordMessage;
          if (wantedMessage(m)) {
            const o = await ingestRecord(ws, SOURCE, toRecord(cfg.guildId, m, { title: t.name, channelName: names.get(forum), via: "forum" }));
            if (o.skipped === 0) ingested++;
          }
        }
        cursors[forum] = t.id;
      }
      cursors[forum] ??= snowflakeAt(new Date());
    } catch (err) {
      log.warn("discord ingest: forum pull failed", { scope: "crumb/discord", workspaceId: ws.id, forum, err: String(err) });
    }
  }
  // Reactions land on older messages too, so each pull looks back a week;
  // the decision engine skips messages it has seen.
  for (const channel of cfg.channels) {
    try {
      for (const m of await reactedMessages(channel, cfg.emoji, weekAgo)) {
        if (!wantedMessage(m)) continue;
        const o = await ingestRecord(ws, SOURCE, toRecord(cfg.guildId, m, { channelName: names.get(channel), via: "reaction" }));
        if (o.skipped === 0) ingested++;
      }
    } catch (err) {
      log.warn("discord ingest: channel pull failed", { scope: "crumb/discord", workspaceId: ws.id, channel, err: String(err) });
    }
  }
  await db.update(workspaces).set({ discord: { ...ws.discord, cursors } }).where(eq(workspaces.id, ws.id));
  return ingested;
}

export async function sweepDiscord(): Promise<{ workspaces: number; ingested: number }> {
  if (!discordConfigured()) return { workspaces: 0, ingested: 0 };
  const rows = await db.select().from(workspaces).where(and(isNotNull(workspaces.discord), sql`${workspaces.discord}->>'guildId' IS NOT NULL`));
  let ingested = 0, count = 0;
  for (const ws of rows) {
    const cfg = readDiscord(ws.discord);
    if (!cfg.guildId || (!cfg.forums.length && !cfg.channels.length) || !integrationsAllowed(ws)) continue;
    count++;
    ingested += await sweepWorkspace(ws, { ...cfg, guildId: cfg.guildId });
  }
  return { workspaces: count, ingested };
}
