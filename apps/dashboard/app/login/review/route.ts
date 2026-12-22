import { NextResponse } from "next/server";
import { safeNextPath, SESSION_COOKIE } from "@/lib/auth";
import { originFromHeaders } from "@/lib/origin";
import { callerIpFromRequest, checkRateLimitAsync } from "@/lib/rate-limit";
import { reviewSignIn } from "@/lib/review-login";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// The password step for the directory reviewers' account (lib/review-login).
export async function POST(req: Request) {
  const base = originFromHeaders(req.headers) ?? req.url;
  const form = await req.formData().catch(() => null);
  const next = safeNextPath(form?.get("next"));
  // Only our own form signs in, as on /login/verify.
  const site = req.headers.get("sec-fetch-site");
  const ours = site !== "cross-site" && site !== "same-site";
  const allowed = (await checkRateLimitAsync(`login:review:${callerIpFromRequest(req)}`, { capacity: 10, refillPerSec: 10 / 3600 })).ok;
  const s = ours && allowed ? await reviewSignIn(String(form?.get("email") ?? ""), String(form?.get("password") ?? "")) : null;

  if (!s) {
    const back = new URL("/login", base);
    back.searchParams.set("e", "password");
    if (next) back.searchParams.set("next", next);
    return NextResponse.redirect(back, 303);
  }
  const res = NextResponse.redirect(new URL(next ?? "/home", base), 303);
  res.cookies.set(SESSION_COOKIE, s.cookieValue, {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", expires: s.expiresAt, path: "/",
  });
  return res;
}
