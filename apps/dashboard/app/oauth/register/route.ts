import { NextResponse } from "next/server";
import { log } from "@/lib/log";
import { registerSharedClient } from "@/lib/oauth";
import { parseRegistration } from "@/lib/oauth-core";
import { callerIpFromRequest, checkRateLimitAsync, tooManyRequests } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /oauth/register (RFC 7591): Claude and ChatGPT register themselves here
// before the first sign-in. Registering grants nothing: a teammate still has
// to approve the app on /oauth/authorize.
export async function POST(req: Request) {
  // Claude's calls share a few addresses, so the limit leaves room for many people.
  const rl = await checkRateLimitAsync(`oauth-register:${callerIpFromRequest(req)}`, { capacity: 60, refillPerSec: 1 });
  if (!rl.ok) return tooManyRequests(rl.retryAfterSeconds);
  const body = await req.json().catch(() => null);
  const r = parseRegistration(body);
  // The AI app only tells people "couldn't register", so both outcomes are logged.
  const asked = { method: String(body?.token_endpoint_auth_method ?? "unset").slice(0, 40), redirect_uris: JSON.stringify(body?.redirect_uris ?? null).slice(0, 300) };
  if (r.ok) log.info("oauth.registered", asked);
  else log.warn("oauth.register_refused", { ...asked, error: r.error });
  if (!r.ok) return NextResponse.json({ error: r.error, error_description: r.description }, { status: 400 });
  const { client: c, secret } = await registerSharedClient(r.name, r.redirectUris);
  return NextResponse.json({
    client_id: c.clientId,
    client_id_issued_at: Math.floor(c.createdAt.getTime() / 1000),
    client_name: c.name,
    redirect_uris: c.redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: r.authMethod,
    ...(r.authMethod === "none" ? {} : { client_secret: secret, client_secret_expires_at: 0 }),
  }, { status: 201, headers: { "cache-control": "no-store" } });
}
