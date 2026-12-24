import { NextResponse } from "next/server";
import { loadSso } from "@/ee/lib/sso/connection";
import { spMetadata } from "@/ee/lib/sso/saml";

// Licensed under the Business Source License 1.1 (see ee/LICENSE).
// GET /api/v1/sso/<workspace>/saml/metadata: Crumb's SP metadata for the IdP.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_req: Request, props: { params: Promise<{ slug: string }> }) {
  const params = await props.params;
  const sso = await loadSso(params.slug);
  if (!sso || sso.connection.protocol !== "saml") return NextResponse.json({ error: "not_configured" }, { status: 404 });
  return new NextResponse(spMetadata(sso), { headers: { "content-type": "application/samlmetadata+xml" } });
}
