import { NextResponse } from "next/server";
import { safeNextPath } from "@/lib/auth";
import { log } from "@/lib/log";
import { appOrigin, loadSso } from "@/ee/lib/sso/connection";
import { samlFor } from "@/ee/lib/sso/saml";
import { OIDC_COOKIE, oidcStart } from "@/ee/lib/sso/oidc";

// Licensed under the Business Source License 1.1 (see ee/LICENSE).
// GET /api/v1/sso/<workspace>/login → the workspace's identity provider.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request, props: { params: Promise<{ slug: string }> }) {
  const params = await props.params;
  const url = new URL(req.url);
  const next = safeNextPath(url.searchParams.get("next"));
  const hint = url.searchParams.get("login_hint");
  const sso = await loadSso(params.slug);
  if (!sso) return NextResponse.redirect(`${appOrigin()}/login?sso_error=not_configured`, 303);
  try {
    if (sso.connection.protocol === "saml") {
      const to = await samlFor(sso).getAuthorizeUrlAsync(next ?? "", undefined, {});
      return NextResponse.redirect(to, 303);
    }
    const s = await oidcStart(sso, next, hint);
    const res = NextResponse.redirect(s.url, 303);
    res.cookies.set(OIDC_COOKIE, s.cookie, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: s.maxAge, path: "/api/v1/sso" });
    return res;
  } catch (err) {
    log.error("sso start failed", { scope: "crumb/sso", workspaceId: sso.workspace.id, err });
    return NextResponse.redirect(`${appOrigin()}/login?sso_error=idp_unreachable`, 303);
  }
}
