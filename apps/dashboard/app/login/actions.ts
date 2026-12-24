"use server";

import { headers } from "next/headers";
import { issueMagicLink, safeNextPath } from "@/lib/auth";
import { emailDown } from "@/lib/email-health";
import { log } from "@/lib/log";
import { isReviewEmail } from "@/lib/review-login";
import { ssoRouteFor } from "@/lib/sso-gate";
import { originFromHeaders } from "@/lib/origin";
import { callerIpFromHeaders, checkRateLimitAsync } from "@/lib/rate-limit";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HOUR = 60 * 60;
let warnedNoClientIp = false;

export type LoginResult =
  | { ok: true; sso?: string; password?: true }
  | { ok: false; error: string };

export async function requestMagicLink(formData: FormData): Promise<LoginResult> {
  const raw = formData.get("email");
  const email = typeof raw === "string" ? raw.trim().toLowerCase() : "";

  if (email.length > 254 || !EMAIL_RE.test(email)) {
    return { ok: false, error: "Please enter a valid email." };
  }

  const h = await headers();
  const origin = originFromHeaders(h);
  if (!origin) return { ok: false, error: "Could not determine host." };

  // The directory reviewers' sample account has a password, not a link.
  if (isReviewEmail(email)) return { ok: true, password: true };

  // Per IP, then per address: nobody floods one inbox (each link also kills
  // the one before it) or sprays links at many. A limited request gets the
  // same answer as a sent link, and both limits run before any account lookup,
  // so neither says whether the address has an account. With no header naming
  // the client ("anon": the app reached directly, no proxy in front), everyone
  // would share one IP bucket and 20 sign-ins an hour would silently lock the
  // whole team out, so only the per-address limit applies.
  const ip = callerIpFromHeaders(h);
  if (ip === "anon" && !warnedNoClientIp) {
    warnedNoClientIp = true;
    log.warn("sign-in requests carry no client IP header (CF-Connecting-IP, X-Real-IP or X-Forwarded-For), so they're limited per address only", { scope: "crumb/login" });
  }
  // The address bucket stops inbox flooding; the IP bucket only stops one
  // source spraying many addresses, so it is wide enough for a whole office
  // or VPN behind one IP (or IPv6 /64).
  const by =
    !(await checkRateLimitAsync(`login:to:${email}`, { capacity: 5, refillPerSec: 5 / HOUR })).ok ? "address"
    : ip !== "anon" && !(await checkRateLimitAsync(`login:ip:${ip}`, { capacity: 200, refillPerSec: 200 / HOUR })).ok ? "ip"
    : null;
  // While the email service refuses everything, everyone hears it, account or
  // not, so this doesn't say who has one either.
  const sent = (): LoginResult => (emailDown()
    ? { ok: false, error: "We can't send email right now, so your sign-in link didn't go out. Please try again later." }
    : { ok: true });
  if (by) {
    // Looks sent on purpose (no account probing); the log is the only trace.
    log.info("sign-in link rate limited", { scope: "crumb/login", by });
    return sent();
  }

  // A verified company domain with SSO signs in at its identity provider.
  const next = safeNextPath(formData.get("next"));
  const sso = await ssoRouteFor(email);
  if (sso) {
    const q = new URLSearchParams({ login_hint: email });
    if (next) q.set("next", next);
    return { ok: true, sso: `/api/v1/sso/${encodeURIComponent(sso.slug)}/login?${q}` };
  }

  await issueMagicLink(email, origin, next);
  return sent();
}
