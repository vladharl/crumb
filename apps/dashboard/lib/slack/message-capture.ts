import "server-only";
import { buildCaptureModal } from "./commands";

// Log a Slack message to Crumb without retyping it: the "Log to Crumb" message
// shortcut opens the /crumb form filled from the message, and a :crumb:
// reaction files it as a capture for triage. Both keep the permalink, the
// author and the channel, and both work in Slack Connect channels, where the
// author is often the customer.

const SLACK_API = "https://slack.com/api";

// The reaction that files a message (a workspace adds a custom :crumb: emoji).
export const CAPTURE_REACTIONS: ReadonlySet<string> = new Set(["crumb"]);
export const MESSAGE_SHORTCUT_ID = "crumb_log_message";
export const MESSAGE_MODAL_ID = "crumb_capture_message";

async function slackGet<T>(token: string, method: string, params: Record<string, string>): Promise<T | null> {
  try {
    const resp = await fetch(`${SLACK_API}/${method}?${new URLSearchParams(params)}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const data = (await resp.json()) as { ok?: boolean } & T;
    return data.ok ? data : null;
  } catch {
    return null;
  }
}

export async function permalink(token: string, channel: string, ts: string): Promise<string | null> {
  const r = await slackGet<{ permalink?: string }>(token, "chat.getPermalink", { channel, message_ts: ts });
  return r?.permalink && /^https:\/\//.test(r.permalink) ? r.permalink : null;
}

// The author as Slack shows them. In a Slack Connect channel an external
// user's email is visible only when their org shares it; null otherwise.
export async function author(token: string, user: string): Promise<{ name: string | null; email: string | null; teamId: string | null }> {
  type R = { user?: { team_id?: string; real_name?: string; name?: string; profile?: { email?: string; real_name?: string; display_name?: string } } };
  const r = await slackGet<R>(token, "users.info", { user });
  const u = r?.user;
  return {
    name: u?.profile?.real_name || u?.real_name || u?.profile?.display_name || u?.name || null,
    email: u?.profile?.email?.toLowerCase() || null,
    teamId: u?.team_id ?? null,
  };
}

export async function channelName(token: string, channel: string): Promise<string | null> {
  const r = await slackGet<{ channel?: { name?: string; is_ext_shared?: boolean } }>(token, "conversations.info", { channel });
  return r?.channel?.name ?? null;
}

// One message by channel and ts: a top-level message or a thread reply.
// Needs channels:history (and groups:history for private channels).
export async function fetchMessage(token: string, channel: string, ts: string): Promise<{ text: string; user: string | null } | null> {
  type M = { ts: string; text?: string; user?: string };
  const r = await slackGet<{ messages?: M[] }>(token, "conversations.replies", { channel, ts, limit: "1", inclusive: "true" });
  const m = r?.messages?.find(x => x.ts === ts) ?? r?.messages?.[0];
  return m ? { text: m.text ?? "", user: m.user ?? null } : null;
}

// Slack markup to plain text: <@U123> mentions, <url|label> links, &amp;.
export function plainText(text: string): string {
  return text
    .replace(/<@[A-Z0-9]+(?:\|([^>]+))?>/g, (_, n) => (n ? `@${n}` : "@someone"))
    .replace(/<#[A-Z0-9]+\|([^>]+)>/g, "#$1")
    .replace(/<(https?:[^|>]+)\|([^>]+)>/g, "$2 ($1)")
    .replace(/<(https?:[^>]+)>/g, "$1")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
    .trim();
}

// A title from the message: its first sentence or line, cut at a word near 90 characters.
export function titleFrom(text: string): string {
  const line = plainText(text).split(/\n/).find(l => l.trim())?.trim() ?? "";
  // Its first sentence, when that is short enough to stand alone.
  const sentence = line.match(/^(.{12,90}?[.!?])(\s|$)/)?.[1];
  const first = sentence ?? line;
  if (first.length <= 90) return first;
  const cut = first.slice(0, 90);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 60))}…`;
}

// Where it came from, as the last lines of the item body.
export function provenance(m: { channel: string | null; authorName: string | null; permalink: string | null; external: boolean }): string {
  const where = m.channel ? `#${m.channel}${m.external ? " (Slack Connect)" : ""}` : "Slack";
  const who = m.authorName ? ` by ${m.authorName}` : "";
  return `From ${where}${who}${m.permalink ? `: ${m.permalink}` : ""}`;
}

export type MessageMeta = { permalink: string | null; channel: string | null; author: string | null; external: boolean };

// The /crumb form, filled from the message. private_metadata carries what
// the submission needs and the form doesn't show.
export function buildMessageModal(
  accounts: Array<{ id: string; name: string }>,
  prefill: { title: string; body: string; email: string | null; accountId: string | null; meta: MessageMeta },
): unknown {
  const modal = buildCaptureModal(accounts) as { blocks: Array<Record<string, unknown>> } & Record<string, unknown>;
  const set = (block: string, patch: Record<string, unknown>) => {
    const b = modal.blocks.find(x => x.block_id === block);
    if (b) b.element = { ...(b.element as object), ...patch };
  };
  if (prefill.title) set("title", { initial_value: prefill.title.slice(0, 150) });
  if (prefill.body) set("body", { initial_value: prefill.body.slice(0, 2900) });
  if (prefill.email) set("email", { initial_value: prefill.email });
  const acct = prefill.accountId ? accounts.find(a => a.id === prefill.accountId) : null;
  if (acct) set("account", { initial_option: { text: { type: "plain_text", text: acct.name.slice(0, 75) }, value: acct.id } });
  return {
    ...modal,
    callback_id: MESSAGE_MODAL_ID,
    title: { type: "plain_text", text: "Log to Crumb" },
    private_metadata: JSON.stringify(prefill.meta).slice(0, 3000),
  };
}

export function readMeta(raw: string | undefined): MessageMeta | null {
  if (!raw) return null;
  try {
    const m = JSON.parse(raw) as Partial<MessageMeta>;
    const link = typeof m.permalink === "string" && /^https:\/\/[^/]+\.slack\.com\//.test(m.permalink) ? m.permalink : null;
    return {
      permalink: link,
      channel: typeof m.channel === "string" ? m.channel.slice(0, 80) : null,
      author: typeof m.author === "string" ? m.author.slice(0, 120) : null,
      external: m.external === true,
    };
  } catch {
    return null;
  }
}
