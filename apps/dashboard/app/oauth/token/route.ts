import { NextResponse } from "next/server";
import { redeemCode, redeemRefresh, type TokenResult } from "@/lib/oauth";
import { callerIpFromRequest, checkRateLimitAsync, tooManyRequests } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /oauth/token (RFC 6749 4.1.3 and 6). Form-encoded. The client
// authenticates with HTTP Basic or client_id + client_secret in the body;
// a public client sends code_verifier (PKCE) instead of a secret.
export async function POST(req: Request) {
  const rl = await checkRateLimitAsync(`oauth-token:${callerIpFromRequest(req)}`, { capacity: 30, refillPerSec: 0.5 });
  if (!rl.ok) return tooManyRequests(rl.retryAfterSeconds);
  const form = new URLSearchParams(await req.text());
  let clientId = form.get("client_id");
  let secret = form.get("client_secret");
  const basic = req.headers.get("authorization");
  if (basic?.startsWith("Basic ")) {
    const [id, s] = Buffer.from(basic.slice(6), "base64").toString("utf8").split(":");
    clientId = decodeURIComponent(id ?? "");
    secret = decodeURIComponent(s ?? "");
  }
  if (!clientId) return out({ ok: false, error: "invalid_client" });
  const grant = form.get("grant_type");
  let r: TokenResult;
  if (grant === "authorization_code") {
    const code = form.get("code"), redirectUri = form.get("redirect_uri");
    if (!code || !redirectUri) return out({ ok: false, error: "invalid_request", description: "code and redirect_uri are required." });
    r = await redeemCode({ clientId, secret, code, redirectUri, verifier: form.get("code_verifier") });
  } else if (grant === "refresh_token") {
    const refreshToken = form.get("refresh_token");
    if (!refreshToken) return out({ ok: false, error: "invalid_request", description: "refresh_token is required." });
    r = await redeemRefresh({ clientId, secret, refreshToken });
  } else {
    r = { ok: false, error: "unsupported_grant_type" };
  }
  return out(r);
}

function out(r: TokenResult): Response {
  const headers = { "cache-control": "no-store", pragma: "no-cache" };
  if (r.ok) {
    const { ok: _ok, ...body } = r;
    return NextResponse.json(body, { headers });
  }
  return NextResponse.json(
    { error: r.error, ...(r.description ? { error_description: r.description } : {}) },
    { status: r.error === "invalid_client" ? 401 : 400, headers },
  );
}
