import "server-only";
import { escapeSlackText } from "./notify";
import type { DigestSection } from "../email/template";

// Posting a dashboard to a Slack channel. The bot can only post where it is a
// member (scope chat:write, no chat:write.public), so the picker lists the
// channels it is in (users.conversations, scopes channels:read, groups:read).

export type SlackChannel = { id: string; name: string; private: boolean };

export async function botChannels(botToken: string): Promise<{ ok: true; channels: SlackChannel[] } | { ok: false; error: string }> {
  const out: SlackChannel[] = [];
  let cursor = "";
  try {
    for (let page = 0; page < 10; page++) {
      const qs = new URLSearchParams({ types: "public_channel,private_channel", exclude_archived: "true", limit: "200" });
      if (cursor) qs.set("cursor", cursor);
      const r = await fetch(`https://slack.com/api/users.conversations?${qs}`, { headers: { authorization: `Bearer ${botToken}` } });
      const data = await r.json() as { ok: boolean; error?: string; channels?: Array<{ id: string; name: string; is_private?: boolean }>; response_metadata?: { next_cursor?: string } };
      if (!data.ok) return { ok: false, error: data.error ?? "slack_error" };
      for (const c of data.channels ?? []) out.push({ id: c.id, name: c.name, private: !!c.is_private });
      cursor = data.response_metadata?.next_cursor ?? "";
      if (!cursor) break;
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "slack_unreachable" };
  }
  return { ok: true, channels: out.sort((a, b) => a.name.localeCompare(b.name)) };
}

type Block = Record<string, unknown>;

/** A dashboard digest as Slack blocks: heading, one section per part, a button to open it. */
export function dashboardBlocks(opts: { title: string; when: string; sections: DigestSection[]; url: string | null }): { text: string; blocks: Block[] } {
  const blocks: Block[] = [
    { type: "header", text: { type: "plain_text", text: opts.title.slice(0, 150), emoji: false } },
    { type: "context", elements: [{ type: "mrkdwn", text: escapeSlackText(opts.when) }] },
  ];
  for (const sec of opts.sections) {
    const lines = sec.lines.map(l => {
      const title = escapeSlackText(l.title);
      const head = l.shortId ? (l.url ? `<${l.url}|${l.shortId}> ${title}` : `${l.shortId} ${title}`) : title;
      return `• ${head}${l.detail ? ` _(${escapeSlackText(l.detail)})_` : ""}`;
    });
    // A section's text is capped at 3000 characters.
    let body = `*${escapeSlackText(sec.heading)}*\n${lines.join("\n")}`;
    if (body.length > 2900) body = `${body.slice(0, 2900)}…`;
    blocks.push({ type: "section", text: { type: "mrkdwn", text: body } });
  }
  if (opts.url) {
    blocks.push({ type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "Open the dashboard" }, url: opts.url }] });
  }
  return { text: `${opts.title}: ${opts.when}`, blocks };
}

export async function postToChannel(botToken: string, channel: string, msg: { text: string; blocks: Block[] }): Promise<{ ok: boolean; error?: string }> {
  try {
    const r = await fetch("https://slack.com/api/chat.postMessage", {
      method: "POST",
      headers: { authorization: `Bearer ${botToken}`, "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ channel, text: msg.text, blocks: msg.blocks, unfurl_links: false, unfurl_media: false }),
    });
    const data = await r.json() as { ok: boolean; error?: string };
    return data.ok ? { ok: true } : { ok: false, error: data.error ?? "slack_error" };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "slack_unreachable" };
  }
}
