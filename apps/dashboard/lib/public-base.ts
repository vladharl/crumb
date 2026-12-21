import "server-only";
import { headers } from "next/headers";
import { originFromHeaders } from "@/lib/origin";
import { HOST_SLUG_HEADER } from "@/lib/custom-domain-edge";

// Where links between public pages point. On the workspace's own domain
// (middleware.ts set the header) the base is "" and the origin is that
// domain, so links read feedback.acme.com/ideas. Everywhere else the base is
// "/<slug>" on the app's origin.
export function publicContext(slug: string): { base: string; origin: string | null; onDomain: boolean } {
  let h: ReturnType<typeof headers> | null = null;
  try { h = headers(); } catch { /* outside a request */ }
  if (h && h.get(HOST_SLUG_HEADER) === slug) {
    const host = (h.get("x-forwarded-host") ?? h.get("host") ?? "").split(",")[0]!.trim();
    const proto = h.get("x-forwarded-proto")?.split(",")[0]?.trim() || "https";
    return { base: "", origin: host ? `${proto}://${host}` : null, onDomain: true };
  }
  return { base: `/${slug}`, origin: h ? originFromHeaders(h) : null, onDomain: false };
}

export const publicBase = (slug: string) => publicContext(slug).base;
