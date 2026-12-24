import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { originFromHeaders } from "@/lib/origin";
import { githubState, portalWorkspace } from "@/lib/portal/server";
import { isDemo } from "@/lib/demo";

export const dynamic = "force-dynamic";

const GH_NONCE_COOKIE = "crumb_portal_gh";

// "Sign in with GitHub" on the ideas portal: off to GitHub's authorization
// for the Crumb GitHub App, back at /api/portal/github/callback.
export async function GET(req: Request, props: { params: Promise<{ slug: string }> }) {
  const params = await props.params;
  const ws = await portalWorkspace(params.slug);
  const clientId = process.env.GITHUB_APP_CLIENT_ID?.trim();
  const origin = originFromHeaders(req.headers);
  if (!ws || isDemo(ws) || !clientId || !origin) return new NextResponse("Not found", { status: 404 });
  const next = new URL(req.url).searchParams.get("next") ?? `/${ws.slug}/ideas`;
  const nonce = randomBytes(16).toString("base64url");
  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", `${origin}/api/portal/github/callback`);
  url.searchParams.set("state", githubState(ws, next, nonce));
  url.searchParams.set("allow_signup", "true");
  const res = NextResponse.redirect(url, 302);
  res.cookies.set(GH_NONCE_COOKIE, nonce, { httpOnly: true, sameSite: "lax", secure: origin.startsWith("https:"), path: "/", maxAge: 600 });
  return res;
}
