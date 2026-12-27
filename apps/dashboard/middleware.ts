import { NextResponse, type NextRequest } from "next/server";
import { domainAction, HOST_SLUG_HEADER, isAppHost, type HostRoute } from "@/lib/custom-domain-edge";

// Custom domains for the public pages (lib/custom-domain.ts). A request on
// the app's own host passes straight through. On any other host, middleware
// asks the app which workspace owns it (an active custom domain), then
// rewrites /ideas, /roadmap, /changelog … to /<slug>/… . Unknown hosts pass
// through unchanged, as before this file existed.

const TTL_MS = 60_000;
const cache = new Map<string, { route: HostRoute | null; at: number }>();

async function lookup(host: string): Promise<HostRoute | null> {
  const hit = cache.get(host);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.route;
  let route: HostRoute | null = null;
  try {
    const base = process.env.CRUMB_INTERNAL_URL?.trim() || `http://127.0.0.1:${process.env.PORT || 3000}`;
    const res = await fetch(`${base}/api/v1/domains/resolve?host=${encodeURIComponent(host)}`, { cache: "no-store" });
    if (res.ok) route = ((await res.json()) as { route: HostRoute | null }).route ?? null;
    else return hit?.route ?? null; // app hiccup: keep the last answer, don't cache
  } catch {
    return hit?.route ?? null;
  }
  if (cache.size > 5000) cache.clear();
  cache.set(host, { route, at: Date.now() });
  return route;
}

export async function middleware(req: NextRequest) {
  const headers = new Headers(req.headers);
  const spoofed = headers.has(HOST_SLUG_HEADER);
  headers.delete(HOST_SLUG_HEADER);

  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").split(",")[0]!.trim().toLowerCase().replace(/:\d+$/, "");
  const path = req.nextUrl.pathname;
  // A link cut in the middle of an encoded letter (…%E0%A4%A). Next fails on
  // it with an error 500, and there is no page behind it.
  try { decodeURIComponent(path); } catch { return NextResponse.rewrite(new URL("/__none/__none", req.url)); }
  if (isAppHost(host, process.env.CRUMB_APP_URL) || path.startsWith("/api/v1/domains/")) {
    return spoofed ? NextResponse.next({ request: { headers } }) : NextResponse.next();
  }
  const route = await lookup(host);
  if (!route) return spoofed ? NextResponse.next({ request: { headers } }) : NextResponse.next();

  const action = domainAction(path, req.method, route);
  switch (action.kind) {
    case "pass":
      return NextResponse.next({ request: { headers } });
    case "redirect": {
      // Build on the visitor's host: behind a proxy nextUrl can carry the
      // internal address.
      const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || req.nextUrl.protocol.replace(":", "");
      return NextResponse.redirect(new URL(`${action.path}${req.nextUrl.search}`, `${proto}://${host}`), 308);
    }
    case "not_found":
    case "rewrite": {
      headers.set(HOST_SLUG_HEADER, route.slug);
      const url = req.nextUrl.clone();
      url.pathname = action.kind === "rewrite" ? action.path : `/${route.slug}/__none`;
      return NextResponse.rewrite(url, { request: { headers } });
    }
  }
}

export const config = {
  // Every path except Next's own static files.
  matcher: ["/((?!_next/static|_next/image).*)"],
};
