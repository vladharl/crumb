import type { ChangelogLink } from "@crumb/db";

// Release metadata on changelog entries (version, links) and the public
// feeds (RSS 2.0 and Atom). Pure and client-safe.

export const MAX_LINKS = 5;

export function cleanVersion(v: string | null | undefined): string | null {
  const t = (v ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
  return t || null;
}

// A label for a link nobody named: GitHub PRs and issues by number, else the
// host ("docs.acme.com").
export function linkLabel(url: string): string {
  try {
    const u = new URL(url);
    const gh = u.hostname === "github.com" && u.pathname.match(/^\/[^/]+\/[^/]+\/(pull|issues)\/(\d+)/);
    if (gh) return `${gh[1] === "pull" ? "Pull request" : "Issue"} #${gh[2]}`;
    return u.hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

// Only http(s) links, at most MAX_LINKS, labels trimmed or derived.
export function cleanLinks(raw: unknown): ChangelogLink[] {
  if (!Array.isArray(raw)) return [];
  const out: ChangelogLink[] = [];
  for (const l of raw) {
    if (!l || typeof l !== "object") continue;
    const url = String((l as { url?: unknown }).url ?? "").trim();
    let ok = false;
    try { ok = ["http:", "https:"].includes(new URL(url).protocol); } catch { ok = false; }
    if (!ok || url.length > 500) continue;
    const label = String((l as { label?: unknown }).label ?? "").trim().slice(0, 60) || linkLabel(url);
    out.push({ label, url });
    if (out.length === MAX_LINKS) break;
  }
  return out;
}

// ─── feeds ───────────────────────────────────────────────────

export type FeedEntry = { id: string; title: string; body: string; version: string | null; links: ChangelogLink[]; publishedAt: Date };
export type FeedSource = { name: string; pageUrl: string; selfUrl: string };

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;")
    // Characters XML 1.0 forbids.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");

export const entryTitle = (e: Pick<FeedEntry, "title" | "version">) => (e.version ? `${e.title} (${e.version})` : e.title);

// The entry's body as simple HTML: paragraphs and its links.
export function entryHtml(e: Pick<FeedEntry, "body" | "links">): string {
  const paras = e.body.trim().split(/\n{2,}/).filter(Boolean).map(p => `<p>${esc(p).replace(/\n/g, "<br/>")}</p>`);
  const links = e.links.length ? `<p>${e.links.map(l => `<a href="${esc(l.url)}">${esc(l.label)}</a>`).join(" · ")}</p>` : "";
  return paras.join("") + links;
}

export function rssXml(src: FeedSource, entries: FeedEntry[]): string {
  const items = entries.map(e => `    <item>
      <title>${esc(entryTitle(e))}</title>
      <link>${esc(`${src.pageUrl}#${e.id}`)}</link>
      <guid isPermaLink="false">${esc(e.id)}</guid>
      <pubDate>${e.publishedAt.toUTCString()}</pubDate>
      <description>${esc(entryHtml(e))}</description>
    </item>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${esc(`${src.name} changelog`)}</title>
    <link>${esc(src.pageUrl)}</link>
    <description>${esc(`What ${src.name} shipped and changed, newest first.`)}</description>
    <atom:link href="${esc(src.selfUrl)}" rel="self" type="application/rss+xml"/>
${entries[0] ? `    <lastBuildDate>${entries[0].publishedAt.toUTCString()}</lastBuildDate>\n` : ""}${items}
  </channel>
</rss>
`;
}

export function atomXml(src: FeedSource, entries: FeedEntry[]): string {
  const updated = (entries[0]?.publishedAt ?? new Date(0)).toISOString();
  const items = entries.map(e => `  <entry>
    <title>${esc(entryTitle(e))}</title>
    <link href="${esc(`${src.pageUrl}#${e.id}`)}"/>
    <id>urn:uuid:${esc(e.id)}</id>
    <updated>${e.publishedAt.toISOString()}</updated>
    <content type="html">${esc(entryHtml(e))}</content>
  </entry>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>${esc(`${src.name} changelog`)}</title>
  <link href="${esc(src.pageUrl)}"/>
  <link rel="self" href="${esc(src.selfUrl)}"/>
  <id>${esc(src.pageUrl)}</id>
  <updated>${updated}</updated>
${items}
</feed>
`;
}
