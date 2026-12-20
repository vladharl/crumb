import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID, sign } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, inboundCaptures, workspaces, type Workspace } from "@crumb/db";

const keys = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { generateKeyPairSync } = require("node:crypto") as typeof import("node:crypto");
  const pair = generateKeyPairSync("ed25519");
  const raw = (pair.publicKey.export({ format: "der", type: "spki" }) as Buffer).subarray(12).toString("hex");
  process.env.DISCORD_APPLICATION_ID = "1111";
  process.env.DISCORD_CLIENT_SECRET = "s";
  process.env.DISCORD_BOT_TOKEN = "b";
  process.env.DISCORD_PUBLIC_KEY = raw;
  return pair;
});

// A Discord server with one forum (two posts) and one channel (one 💡 message).
const GUILD = "900000000000000001";
const FORUM = "900000000000000010";
const CHAN = "900000000000000020";
const calls = vi.hoisted(() => [] as Array<{ url: string; method: string; body?: string }>);
const now = BigInt(Date.now() - 1420070400000) << 22n;
const id = (offset: number) => (now - BigInt(offset) * (1n << 22n) * 60_000n).toString(); // minutes ago
const T1 = id(30), T2 = id(20), M1 = id(10), M2 = id(5);
const user = (n: string) => ({ id: `7000${n}`, username: n, global_name: n.toUpperCase() });
const msg = (mid: string, channel: string, content: string, over: Record<string, unknown> = {}) =>
  ({ id: mid, channel_id: channel, content, timestamp: new Date().toISOString(), author: user("ada"), ...over });

vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
  const u = String(url);
  calls.push({ url: u, method: init?.method ?? "GET", body: init?.body ? String(init.body) : undefined });
  const ok = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
  if (u.endsWith(`/guilds/${GUILD}/channels`)) return ok([
    { id: FORUM, name: "ideas", type: 15 }, { id: CHAN, name: "general", type: 0 }, { id: "9", name: "voice", type: 2 },
  ]);
  if (u.endsWith(`/guilds/${GUILD}/threads/active`)) return ok({ threads: [
    { id: T2, name: "Offline mode", type: 11, parent_id: FORUM }, { id: T1, name: "CSV export", type: 11, parent_id: FORUM },
    { id: id(1), name: "elsewhere", type: 11, parent_id: "123456" },
  ] });
  if (u.includes(`/channels/${FORUM}/threads/archived`)) return ok({ threads: [] });
  if (u.endsWith(`/channels/${T1}/messages/${T1}`)) return ok(msg(T1, T1, "Let us export requests to CSV"));
  if (u.endsWith(`/channels/${T2}/messages/${T2}`)) return ok(msg(T2, T2, "Work offline on the train", { author: user("bo") }));
  if (u.includes(`/channels/${CHAN}/messages`)) return ok([
    msg(M2, CHAN, "nice", { reactions: [{ count: 2, emoji: { id: null, name: "👍" } }] }),
    msg(M1, CHAN, "Can the widget follow dark mode?", { reactions: [{ count: 1, emoji: { id: null, name: "💡" } }] }),
    msg(id(4), CHAN, "beep", { author: { ...user("bot"), bot: true }, reactions: [{ count: 1, emoji: { id: null, name: "💡" } }] }),
  ]);
  return ok({});
});

import {
  fileFromAction, outcomeText, reacted, sweepDiscord, toRecord, verifyDiscordSignature, wantedMessage, type DiscordMessage,
} from "@/lib/integrations/discord";
import { emojiMatches, readDiscord, snowflakeAt, snowflakeTime } from "@/lib/integrations/discord-config";
import { POST as interactions } from "@/app/api/integrations/discord/interactions/route";

describe("discord rules", () => {
  it("defaults to nothing read and the 💡 reaction", () => {
    const c = readDiscord(null);
    expect(c).toMatchObject({ guildId: null, forums: [], channels: [], emoji: "💡" });
    expect(readDiscord({ forums: ["12345", "nope"], emoji: " " }).forums).toEqual(["12345"]);
  });
  it("reads a snowflake's time and back", () => {
    const d = new Date("2026-12-20T12:00:00Z");
    expect(snowflakeTime(snowflakeAt(d)).toISOString()).toBe(d.toISOString());
  });
  it("matches standard and custom emoji", () => {
    expect(emojiMatches("💡", { id: null, name: "💡" })).toBe(true);
    expect(emojiMatches("idea:42", { id: "42", name: "idea" })).toBe(true);
    expect(emojiMatches("idea", { id: "42", name: "idea" })).toBe(true);
    expect(emojiMatches("💡", { id: null, name: "👍" })).toBe(false);
  });
  it("skips bots, webhooks and empty text", () => {
    const m = msg("1", "2", "hi") as DiscordMessage;
    expect(wantedMessage(m)).toBe(true);
    expect(wantedMessage({ ...m, author: { ...m.author, bot: true } })).toBe(false);
    expect(wantedMessage({ ...m, webhook_id: "9" })).toBe(false);
    expect(wantedMessage({ ...m, content: "  " })).toBe(false);
    expect(reacted({ ...m, reactions: [{ count: 1, emoji: { id: null, name: "💡" } }] }, "💡")).toBe(true);
  });
  it("makes a Community record with a placeholder address", () => {
    const r = toRecord(GUILD, msg("55", "66", "Add SSO") as DiscordMessage, { title: "SSO", via: "forum" });
    expect(r).toMatchObject({
      externalId: "msg:55", authorEmail: "7000ada@discord.invalid", authorName: "ADA", subject: "SSO", accountName: "Community",
      url: `https://discord.com/channels/${GUILD}/66/55`,
    });
  });
  it("says what happened", () => {
    const o = { promoted: 0, attached: 0, held: 0, dropped: 0, skipped: 0 };
    expect(outcomeText({ ...o, promoted: 1 })).toBe("Filed in Crumb.");
    expect(outcomeText({ ...o, held: 1 })).toMatch(/review/);
    expect(outcomeText({ ...o, skipped: 1 })).toBe("Already in Crumb.");
    expect(outcomeText({ ...o, dropped: 1 })).toMatch(/didn't find/);
  });
});

describe("discord ingest", () => {
  let ws: Workspace;
  beforeAll(async () => {
    [ws] = await db.insert(workspaces).values({
      name: "Discord Co", slug: `dc-${randomUUID().slice(0, 8)}`,
      discord: { guildId: GUILD, guildName: "Acme Community", forums: [FORUM], channels: [CHAN] },
    }).returning();
  });
  afterAll(async () => {
    await db.delete(inboundCaptures).where(eq(inboundCaptures.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  });

  const captures = () => db.select().from(inboundCaptures).where(and(eq(inboundCaptures.workspaceId, ws.id), eq(inboundCaptures.source, "discord")));

  it("pulls forum posts and reacted messages, once", async () => {
    await sweepDiscord();
    const rows = await captures();
    expect(rows.map(r => r.subject ?? r.body).sort()).toEqual(["CSV export", "Can the widget follow dark mode?", "Offline mode"]);
    expect(rows.every(r => r.status === "pending")).toBe(true);
    const [after] = await db.select({ d: workspaces.discord }).from(workspaces).where(eq(workspaces.id, ws.id));
    expect(after!.d!.cursors![FORUM]).toBe(T2);
    await sweepDiscord();
    expect((await captures()).length).toBe(3);
  });

  it("files a message from the action and knows a repeat", async () => {
    const m = msg(id(2), CHAN, "Slack digest per channel please") as DiscordMessage;
    const i = { type: 2, token: "tok", application_id: "1111", guild_id: GUILD, member: { user: user("mod") },
      data: { name: "File in Crumb", type: 3, target_id: m.id, resolved: { messages: { [m.id]: m } } } };
    expect(await fileFromAction(ws, i)).toMatch(/review/);
    expect(await fileFromAction(ws, i)).toBe("Already in Crumb.");
    const row = (await captures()).find(r => r.body.startsWith("Slack digest"));
    expect(JSON.parse(row!.rawMeta!)).toMatchObject({ via: "action", filedBy: "MOD" });
  });

  it("checks Discord's signature on the interactions endpoint", async () => {
    const body = JSON.stringify({ type: 1 });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = sign(null, Buffer.from(ts + body), keys.privateKey).toString("hex");
    const req = (s: string) => new Request("http://x/api/integrations/discord/interactions", {
      method: "POST", body, headers: { "x-signature-ed25519": s, "x-signature-timestamp": ts },
    });
    const good = await interactions(req(sig));
    expect(await good.json()).toEqual({ type: 1 });
    expect((await interactions(req("00".repeat(64)))).status).toBe(401);
    expect(verifyDiscordSignature(process.env.DISCORD_PUBLIC_KEY!, sig, ts, body + " ")).toBe(false);
  });

  it("answers an unconnected server in words", async () => {
    const body = JSON.stringify({ type: 2, token: "t", application_id: "1", guild_id: "555555555555", data: { name: "File in Crumb", type: 3 } });
    const ts = "1";
    const sig = sign(null, Buffer.from(ts + body), keys.privateKey).toString("hex");
    const r = await interactions(new Request("http://x", { method: "POST", body, headers: { "x-signature-ed25519": sig, "x-signature-timestamp": ts } }));
    expect((await r.json()).data.content).toMatch(/isn't connected/);
  });
});
