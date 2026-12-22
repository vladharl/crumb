import { NextResponse } from "next/server";
import { SCOPES } from "@/lib/api-scopes";
import { originFromHeaders } from "@/lib/origin";

export const dynamic = "force-dynamic";

// RFC 8414 metadata, so OAuth libraries can find the endpoints.
export function GET(req: Request) {
  // Not req.url alone: behind the tunnel that is the internal address.
  const o = originFromHeaders(req.headers) ?? new URL(req.url).origin;
  return NextResponse.json({
    issuer: o,
    authorization_endpoint: `${o}/oauth/authorize`,
    token_endpoint: `${o}/oauth/token`,
    registration_endpoint: `${o}/oauth/register`,
    revocation_endpoint: `${o}/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post", "none"],
    scopes_supported: SCOPES.map(s => s.key),
  });
}
