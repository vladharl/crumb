import "server-only";
import { originFromHeaders } from "@/lib/origin";
import { publicPageUrl } from "@/lib/custom-domain-edge";
import { publicWorkspace } from "@/lib/public-follows";
import { listPublicChangelog } from "@/lib/changelog";
import { atomXml, rssXml, type FeedEntry } from "@/lib/changelog-release";

// GET /<slug>/changelog/rss.xml and /atom.xml: the public changelog as a feed.
// 404 while the public pages are off, like the page itself.
export async function feedResponse(req: Request, slug: string, kind: "rss" | "atom"): Promise<Response> {
  const ws = await publicWorkspace(slug);
  if (!ws) return new Response("Not found", { status: 404 });
  const origin = originFromHeaders(req.headers) ?? new URL(req.url).origin;
  const entries: FeedEntry[] = (await listPublicChangelog(ws.id))
    .slice(0, 50)
    .map(e => ({ id: e.id, title: e.title, body: e.body, version: e.version, links: e.links, publishedAt: e.publishedAt! }));
  const src = { name: ws.name, pageUrl: publicPageUrl(ws, origin, "/changelog"), selfUrl: publicPageUrl(ws, origin, `/changelog/${kind}.xml`) };
  return new Response(kind === "rss" ? rssXml(src, entries) : atomXml(src, entries), {
    headers: {
      "content-type": kind === "rss" ? "application/rss+xml; charset=utf-8" : "application/atom+xml; charset=utf-8",
      "cache-control": "public, max-age=300",
    },
  });
}
