import "server-only";
import type { publicFetch } from "@/lib/public-fetch";
import { FeedbackSyncError, vendorFetch } from "@/lib/integrations/feedback/types";

// Outside production, CRUMB_SIGNALS_TEST_ORIGIN sends every store and social
// API call to a local stand-in (scripts/signals-standin.mjs). Ignored in
// production builds, so a stray env var can't redirect real credentials.
export function testOrigin(): string | null {
  return process.env.NODE_ENV !== "production" ? process.env.CRUMB_SIGNALS_TEST_ORIGIN?.trim() || null : null;
}

// The real host, or the stand-in with the same path.
export function apiUrl(real: string): URL {
  const u = new URL(real);
  const t = testOrigin();
  if (!t) return u;
  const s = new URL(t);
  u.protocol = s.protocol; u.host = s.host;
  return u;
}

// A next-page link a source handed back must stay on that source's host, so a
// tampered response can't walk the credentials elsewhere.
export function sameHost(next: string, base: URL): URL | null {
  try {
    const u = new URL(next);
    return u.host === base.host && u.protocol === base.protocol ? u : null;
  } catch { return null; }
}

export async function getJson<T>(url: URL, headers: Record<string, string>, call?: typeof publicFetch): Promise<T> {
  const r = await vendorFetch(url, { headers: { accept: "application/json", ...headers } }, call);
  try { return (await r.json()) as T; } catch { throw new FeedbackSyncError("transient", "bad JSON"); }
}

export { FeedbackSyncError };
