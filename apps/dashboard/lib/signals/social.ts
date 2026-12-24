import "server-only";
import type { SignalAdapter, SignalPage, SignalRecord, SourceCreds } from "./types";
import { FeedbackSyncError, apiUrl, getJson, sameHost } from "./http";
import { publicFetch } from "@/lib/public-fetch";
import { vendorFetch } from "@/lib/integrations/feedback/types";

// Public conversation: Reddit, X and Discourse. Each one searches for the
// buyer's own keywords and keeps the posts as signals with no account. The
// buyer brings their own credentials and pays the platform directly where it
// charges. All three were tested on a local stand-in only
// (scripts/signals-standin.mjs).

const MAX_PAGES = 10;
const UA = "crumb-signals/1.0";

const plain = (html: string) => html
  .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
  .replace(/<br\s*\/?>|<\/p>/gi, "\n")
  .replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'")
  .replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();

/** Keyword match for sources that can't search: any of the comma-separated terms, case ignored. */
export function matchesQuery(text: string, query: string | undefined): boolean {
  const terms = (query ?? "").split(",").map(t => t.trim().toLowerCase()).filter(Boolean);
  if (!terms.length) return true;
  const t = text.toLowerCase();
  return terms.some(q => t.includes(q));
}

// ── Reddit ───────────────────────────────────────────────
// Reddit's Data API needs an app Reddit has approved (Responsible Builder
// Policy, since November 2025), and commercial use needs a contract with
// Reddit. The buyer brings that app's client id and secret ("id:secret").
// Token: client credentials grant. Search: /r/{subs}/search sorted new, or
// site-wide search with no subreddits. Cursor: newest created_utc stored.

type RedditPost = { id: string; name: string; title?: string; selftext?: string; author?: string; created_utc?: number; permalink?: string; subreddit?: string; score?: number; num_comments?: number; over_18?: boolean };
type RedditListing = { data?: { children?: Array<{ kind: string; data: RedditPost }>; after?: string | null } };

export function subredditList(v: unknown): string[] {
  const raw = Array.isArray(v) ? v.join(",") : typeof v === "string" ? v : "";
  return [...new Set(raw.split(/[,\s]+/).map(s => s.replace(/^\/?r\//i, "").trim()).filter(s => /^[A-Za-z0-9_]{2,21}$/.test(s)))].slice(0, 20);
}

export function redditRecord(p: RedditPost): SignalRecord | null {
  if (!p.id || !p.created_utc || p.over_18) return null;
  // The title shows on its own; the body is the post's text, or the title
  // again for a link or title-only post.
  const body = (p.selftext ?? "").trim() || (p.title ?? "").trim();
  if (!body) return null;
  return {
    externalId: p.name || `t3_${p.id}`, title: p.title ?? null, body, occurredAt: new Date(p.created_utc * 1000),
    author: p.author && p.author !== "[deleted]" ? `u/${p.author}` : null, platform: "web",
    url: p.permalink ? `https://www.reddit.com${p.permalink}` : null,
    meta: { subreddit: p.subreddit ?? null, score: p.score ?? null, comments: p.num_comments ?? null },
  };
}

async function redditToken(secret: string): Promise<string> {
  const [id, pass] = [secret.slice(0, secret.indexOf(":")), secret.slice(secret.indexOf(":") + 1)];
  if (!secret.includes(":") || !id || !pass) throw new FeedbackSyncError("config", "Paste the Reddit app's client id and secret as id:secret.");
  const r = await vendorFetch(apiUrl("https://www.reddit.com/api/v1/access_token"), {
    method: "POST",
    headers: { authorization: `Basic ${Buffer.from(`${id}:${pass}`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded", "user-agent": UA },
    body: new URLSearchParams({ grant_type: "client_credentials" }),
  });
  const j = (await r.json().catch(() => ({}))) as { access_token?: string };
  if (!j.access_token) throw new FeedbackSyncError("auth", "Reddit returned no access token.");
  return j.access_token;
}

export const reddit: SignalAdapter = {
  kind: "reddit",
  async listSince(src: SourceCreds): Promise<SignalPage> {
    const q = src.config.query?.trim();
    if (!q || !src.secret) throw new FeedbackSyncError("config", "Reddit needs keywords and the app's client id and secret.");
    const subs = subredditList(src.config.subreddits);
    const headers = { authorization: `Bearer ${await redditToken(src.secret)}`, "user-agent": UA };
    const since = Number(src.cursor) || 0;
    const first = apiUrl(subs.length ? `https://oauth.reddit.com/r/${subs.join("+")}/search` : "https://oauth.reddit.com/search");
    // Reddit's search takes OR between terms; the setting is comma-separated.
    first.searchParams.set("q", q.split(",").map(t => t.trim()).filter(Boolean).map(t => (/\s/.test(t) ? `"${t}"` : t)).join(" OR "));
    first.searchParams.set("sort", "new");
    first.searchParams.set("limit", "100");
    first.searchParams.set("raw_json", "1");
    if (subs.length) first.searchParams.set("restrict_sr", "1");
    const records: SignalRecord[] = [];
    let url: URL | null = first;
    for (let i = 0; url && i < MAX_PAGES; i++) {
      const page: RedditListing = await getJson<RedditListing>(url, headers);
      let older = false;
      for (const c of page.data?.children ?? []) {
        if (c.kind !== "t3") continue;
        if ((c.data.created_utc ?? 0) <= since) { older = true; continue; }
        const r = redditRecord(c.data);
        if (r) records.push(r);
      }
      const after = page.data?.after;
      if (!after || older) break;
      const next = new URL(first); next.searchParams.set("after", after);
      url = sameHost(next.toString(), first);
    }
    const t = Math.max(since, ...records.map(r => Math.floor(r.occurredAt.getTime() / 1000)));
    return { records, nextCursor: t > 0 ? String(t) : src.cursor, done: true };
  },
};

// ── X ────────────────────────────────────────────────────
// GET /2/tweets/search/recent: the last 7 days, 10 to 100 a page. X bills
// pay per use for each post read, to the buyer's own developer account (their
// bearer token). Cursor: the newest post id (since_id). Retweets are left out
// in the query; a first run reads at most 200 posts to cap a surprise bill.

type XPost = { id: string; text?: string; created_at?: string; author_id?: string; lang?: string; public_metrics?: { like_count?: number; retweet_count?: number; reply_count?: number } };
type XUser = { id: string; username?: string };
type XSearch = { data?: XPost[]; includes?: { users?: XUser[] }; meta?: { newest_id?: string; next_token?: string; result_count?: number } };

export function xQuery(q: string): string {
  const terms = q.split(",").map(t => t.trim()).filter(Boolean).map(t => (/\s/.test(t) ? `"${t.replace(/"/g, "")}"` : t));
  return `(${terms.join(" OR ")}) -is:retweet`.slice(0, 4096);
}

export function xRecord(p: XPost, users: Map<string, string>): SignalRecord | null {
  if (!p.id || !p.text?.trim()) return null;
  const handle = p.author_id ? users.get(p.author_id) : undefined;
  return {
    externalId: p.id, body: p.text.trim(), occurredAt: p.created_at ? new Date(p.created_at) : new Date(),
    author: handle ? `@${handle}` : null, lang: p.lang && p.lang !== "und" ? p.lang : null, platform: "web",
    url: handle ? `https://x.com/${handle}/status/${p.id}` : `https://x.com/i/web/status/${p.id}`,
    meta: { likes: p.public_metrics?.like_count ?? null, reposts: p.public_metrics?.retweet_count ?? null, replies: p.public_metrics?.reply_count ?? null },
  };
}

const FIRST_RUN_PAGES = 2;

export const x: SignalAdapter = {
  kind: "x",
  async listSince(src: SourceCreds): Promise<SignalPage> {
    const q = src.config.query?.trim();
    if (!q || !src.secret) throw new FeedbackSyncError("config", "X needs keywords and a bearer token.");
    const headers = { authorization: `Bearer ${src.secret.trim()}` };
    const first = apiUrl("https://api.x.com/2/tweets/search/recent");
    first.searchParams.set("query", xQuery(q));
    first.searchParams.set("max_results", "100");
    first.searchParams.set("tweet.fields", "created_at,author_id,lang,public_metrics");
    first.searchParams.set("expansions", "author_id");
    first.searchParams.set("user.fields", "username");
    if (src.cursor && /^\d{1,19}$/.test(src.cursor)) first.searchParams.set("since_id", src.cursor);
    const records: SignalRecord[] = [];
    let newest = src.cursor && /^\d{1,19}$/.test(src.cursor) ? src.cursor : null;
    let url: URL | null = first;
    const pages = src.cursor ? MAX_PAGES : FIRST_RUN_PAGES;
    for (let i = 0; url && i < pages; i++) {
      const page: XSearch = await getJson<XSearch>(url, headers);
      const users = new Map((page.includes?.users ?? []).map(u => [u.id, u.username ?? ""]));
      for (const p of page.data ?? []) { const r = xRecord(p, users); if (r) records.push(r); }
      // Post ids are 64-bit; compare as BigInt.
      if (page.meta?.newest_id && (!newest || BigInt(page.meta.newest_id) > BigInt(newest))) newest = page.meta.newest_id;
      const tok = page.meta?.next_token;
      if (!tok) break;
      const next = new URL(first); next.searchParams.set("next_token", tok);
      url = sameHost(next.toString(), first);
    }
    return { records, nextCursor: newest, done: true };
  },
};

// ── Discourse ────────────────────────────────────────────
// A community forum (the buyer's own, or one they read). /posts.json lists
// the latest posts across the forum, newest first, paged with ?before=<post
// id>. A private forum needs an API key and a username (sent as the Api-Key
// and Api-Username headers); a public one needs neither. Keywords, if set,
// filter the posts here. Cursor: the highest post id stored.

type DiscoursePost = { id: number; username?: string; created_at?: string; cooked?: string; raw?: string; topic_id?: number; topic_slug?: string; topic_title?: string; post_number?: number; hidden?: boolean; deleted_at?: string | null; post_type?: number };

// The forum's address with no trailing slash: https://acme.com/community.
const root = (b: URL) => `${b.origin}${b.pathname.replace(/\/+$/, "")}`;

export function forumBase(v: string | undefined): URL | null {
  try {
    const u = new URL((v ?? "").trim());
    if (u.protocol !== "https:" || u.username || u.password) return null;
    u.pathname = u.pathname.replace(/\/+$/, ""); u.search = ""; u.hash = "";
    return u;
  } catch { return null; }
}

export function discourseRecord(p: DiscoursePost, base: URL): SignalRecord | null {
  if (!p.id || p.hidden || p.deleted_at || (p.post_type && p.post_type !== 1)) return null;
  const body = (p.raw ?? "").trim() || plain(p.cooked ?? "");
  if (!body) return null;
  const path = p.topic_id ? `/t/${p.topic_slug || "-"}/${p.topic_id}/${p.post_number ?? 1}` : "";
  return {
    externalId: String(p.id), title: p.post_number === 1 ? p.topic_title ?? null : null, body,
    occurredAt: p.created_at ? new Date(p.created_at) : new Date(), author: p.username ?? null, platform: "web",
    url: path ? `${root(base)}${path}` : null,
    meta: { topic: p.topic_title ?? null, topicId: p.topic_id ?? null },
  };
}

export const discourse: SignalAdapter = {
  kind: "discourse",
  async listSince(src: SourceCreds): Promise<SignalPage> {
    const base = forumBase(src.config.baseUrl);
    if (!base) throw new FeedbackSyncError("config", "Discourse needs the forum's https address.");
    let headers: Record<string, string> = {};
    if (src.secret) {
      const [user, ...rest] = src.secret.split(":");
      const key = rest.join(":").trim();
      if (!user?.trim() || !key) throw new FeedbackSyncError("config", "Paste the API key as username:key.");
      headers = { "Api-Username": user.trim(), "Api-Key": key };
    }
    const since = Number(src.cursor) || 0;
    const first = apiUrl(`${root(base)}/posts.json`);
    const records: SignalRecord[] = [];
    let top = since;
    let url: URL | null = first;
    for (let i = 0; url && i < MAX_PAGES; i++) {
      const page: { latest_posts?: DiscoursePost[] } = await getJson<{ latest_posts?: DiscoursePost[] }>(url, headers, publicFetch);
      const posts = page.latest_posts ?? [];
      let older = false, low = Infinity;
      for (const p of posts) {
        low = Math.min(low, p.id);
        if (p.id <= since) { older = true; continue; }
        top = Math.max(top, p.id);
        const r = discourseRecord(p, base);
        if (r && matchesQuery(`${r.title ?? ""} ${r.body}`, src.config.query)) records.push(r);
      }
      // The first run reads one page: the forum's recent past, not its archive.
      if (!posts.length || older || !since || !Number.isFinite(low)) break;
      const next = new URL(first); next.searchParams.set("before", String(low));
      url = sameHost(next.toString(), first);
    }
    return { records, nextCursor: top > 0 ? String(top) : src.cursor, done: true };
  },
};
