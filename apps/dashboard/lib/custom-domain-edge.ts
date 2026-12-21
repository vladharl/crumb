// Pure routing rules for custom domains, shared by middleware.ts (edge
// runtime: no database, no node:*) and tests.

// Set by middleware on requests it rewrote from a custom domain; never
// trusted from the client (middleware deletes any incoming copy).
export const HOST_SLUG_HEADER = "x-crumb-host-slug";

export type HostRoute = { slug: string; home: string | null };

export type DomainAction =
  | { kind: "pass" }
  | { kind: "rewrite"; path: string }
  | { kind: "redirect"; path: string }
  | { kind: "not_found" };

// Hosts that are never a custom domain: the app's own host and local ones.
export function isAppHost(host: string, appUrl: string | undefined): boolean {
  const h = host.toLowerCase().replace(/:\d+$/, "");
  if (!h || h === "localhost" || h.endsWith(".localhost") || h === "127.0.0.1" || h === "[::1]" || h === "0.0.0.0") return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) return true;
  if (appUrl) {
    try { if (new URL(appUrl).hostname.toLowerCase() === h) return true; } catch { /* bad env: ignore */ }
  }
  return false;
}

// What a request for `path` on a custom domain mapped to `route` becomes.
//   /                -> the home page (portal or roadmap), or 404
//   /<slug>/x        -> redirect to /x (old links keep working, one URL each)
//   /api, /_next, files at the root (icon.svg) -> as is
//   anything else    -> /<slug>/x, so dashboard routes 404 there
export function domainAction(path: string, method: string, route: HostRoute): DomainAction {
  if (path.startsWith("/api/") || path.startsWith("/_next/") || path.startsWith("/fonts/")) return { kind: "pass" };
  if (/^\/[^/]+\.(svg|ico|png|txt|webmanifest)$/.test(path)) return { kind: "pass" };
  if (path === "/" || path === "") return route.home ? { kind: "rewrite", path: `/${route.slug}${route.home}` } : { kind: "not_found" };
  const own = `/${route.slug}`;
  if (path === own || path.startsWith(`${own}/`)) {
    const rest = path.slice(own.length) || "/";
    if (method === "GET" || method === "HEAD") return { kind: "redirect", path: rest };
    return { kind: "rewrite", path };
  }
  return { kind: "rewrite", path: `${own}${path}` };
}

type LinkWs = { slug: string; customDomain?: string | null; customDomainStatus?: string | null };

// An absolute link to a public page, for emails and feeds: the custom domain
// when it's active, else <origin>/<slug>. path starts with "/" ("/roadmap").
export function publicPageUrl(ws: LinkWs, origin: string, path: string): string {
  if (ws.customDomain && ws.customDomainStatus === "active") return `https://${ws.customDomain}${path}`;
  return `${origin}/${ws.slug}${path}`;
}
