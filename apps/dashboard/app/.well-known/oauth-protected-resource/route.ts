import { NextResponse } from "next/server";
import { originFromHeaders } from "@/lib/origin";

export const dynamic = "force-dynamic";

// RFC 9728: tells an MCP client where to sign in. `resource` must equal the
// MCP address the person typed.
export function GET(req: Request) {
  const o = originFromHeaders(req.headers) ?? new URL(req.url).origin;
  return NextResponse.json({
    resource: `${o}/api/mcp`,
    resource_name: "Crumb",
    authorization_servers: [o],
    scopes_supported: ["read", "write"],
    bearer_methods_supported: ["header"],
  });
}
