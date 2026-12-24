import { NextResponse } from "next/server";
import { log } from "@/lib/log";
import { appOrigin, loadSso } from "@/ee/lib/sso/connection";
import { samlClaims, samlFor } from "@/ee/lib/sso/saml";
import { completeSsoSignIn } from "@/ee/lib/sso/signin";

// Licensed under the Business Source License 1.1 (see ee/LICENSE).
// POST /api/v1/sso/<workspace>/saml/acs: the IdP posts the SAMLResponse here.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: Request, props: { params: Promise<{ slug: string }> }) {
  const params = await props.params;
  const sso = await loadSso(params.slug);
  if (!sso || sso.connection.protocol !== "saml") return NextResponse.redirect(`${appOrigin()}/login?sso_error=not_configured`, 303);
  const form = await req.formData();
  const body: Record<string, string> = {};
  for (const [k, v] of form.entries()) if (typeof v === "string") body[k] = v;
  try {
    const { profile } = await samlFor(sso).validatePostResponseAsync(body);
    if (!profile) throw new Error("no_profile");
    return completeSsoSignIn(sso, samlClaims(profile), body.RelayState || null);
  } catch (err) {
    log.warn("saml response rejected", { scope: "crumb/sso", workspaceId: sso.workspace.id, err: (err as Error).message });
    return NextResponse.redirect(`${appOrigin()}/login?sso_error=invalid_response`, 303);
  }
}
