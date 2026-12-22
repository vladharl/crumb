import { NextResponse } from "next/server";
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
  const r = parseRegistration(await req.json().catch(() => null));
  if (!r.ok) return NextResponse.json({ error: r.error, error_description: r.description }, { status: 400 });
  const c = await registerSharedClient(r.name, r.redirectUris);
  return NextResponse.json({
    client_id: c.clientId,
    client_id_issued_at: Math.floor(c.createdAt.getTime() / 1000),
    client_name: c.name,
    redirect_uris: c.redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  }, { status: 201, headers: { "cache-control": "no-store" } });
}
