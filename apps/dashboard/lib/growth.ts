import type { Workspace } from "@crumb/db";
import { isCloud } from "./tier";
import { workspacePlan } from "./entitlements";

// Two small growth loops, kept together so their rules sit in one place:
//
// 1. "Powered by Crumb". Free Cloud workspaces show a small link on the
//    widget, the public roadmap and changelog, and customer emails. Paid plans
//    hide it. Self-host never shows it: those installs are the operator's own.
// 2. Signup attribution. A self-serve signup records where it came from, so the
//    weekly scoreboard can count signups per channel. No cookies are involved:
//    only the signup page's own query string and Referer header are read.

const SITE = "https://crumb.localhostlabs.net/";

export type BadgeSurface = "widget" | "roadmap" | "changelog" | "email";

export function showPoweredBy(ws: Pick<Workspace, "planId" | "subscriptionStatus" | "trialEndsAt">): boolean {
  return isCloud() && workspacePlan(ws) === "free";
}

// The badge's link. The site carries ref/utm on to its signup buttons, so a
// workspace made from a badge click is attributed to the workspace that showed it.
export function poweredByUrl(slug: string, surface: BadgeSurface): string {
  const u = new URL(SITE);
  u.searchParams.set("ref", slug);
  u.searchParams.set("utm_source", "badge");
  u.searchParams.set("utm_medium", surface);
  return u.toString();
}

const KEYS = ["ref", "utm_source", "utm_medium", "utm_campaign"] as const;
const SAFE = /[^a-z0-9._\-]/gi;
const MAX = 200;

// "ref=acme;utm_source=badge;utm_medium=widget", or "referer=news.ycombinator.com"
// when the query string names nothing. Values are cut to a safe alphabet, so the
// string is never markup and never grows past MAX. Null when nothing is known.
export function signupSource(params: Record<string, unknown>, referer?: string | null): string | null {
  const parts: string[] = [];
  for (const k of KEYS) {
    const v = params[k];
    if (typeof v !== "string") continue;
    const clean = v.replace(SAFE, "").slice(0, 60);
    if (clean) parts.push(`${k}=${clean}`);
  }
  if (!parts.length && referer) {
    try {
      const host = new URL(referer).hostname.replace(SAFE, "");
      if (host) parts.push(`referer=${host}`);
    } catch { /* not a URL: ignore */ }
  }
  return parts.length ? parts.join(";").slice(0, MAX) : null;
}

// Re-check a value that came back from the browser in a hidden field.
export function cleanSignupSource(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw) return null;
  const parts = raw.split(";").map(p => {
    const [k, v = ""] = p.split("=");
    const key = (k ?? "").replace(SAFE, "");
    const val = v.replace(SAFE, "").slice(0, 60);
    return key && val && (KEYS as readonly string[]).concat("referer").includes(key) ? `${key}=${val}` : "";
  }).filter(Boolean);
  return parts.length ? parts.join(";").slice(0, MAX) : null;
}
