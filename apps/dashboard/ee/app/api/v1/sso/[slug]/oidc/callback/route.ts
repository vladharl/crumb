import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { log } from "@/lib/log";
import { appOrigin, loadSso, spUrls } from "@/ee/lib/sso/connection";
import { OIDC_COOKIE, oidcFinish } from "@/ee/lib/sso/oidc";
import { completeSsoSignIn } from "@/ee/lib/sso/signin";

// Licensed under the Business Source License 1.1 (see ee/LICENSE).
// GET /api/v1/sso/<workspace>/oidc/callback: the IdP returns the code here.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request, props: { params: Promise<{ slug: string }> }) {
  const params = await props.params;
  const sso = await loadSso(params.slug);
  if (!sso || sso.connection.protocol !== "oidc") return NextResponse.redirect(`${appOrigin()}/login?sso_error=not_configured`, 303);
  // Rebuilt on the public origin, so it matches the registered redirect URI
  // whatever host the proxy handed the app.
  const callback = new URL(spUrls(sso.workspace.slug).oidcRedirect);
  callback.search = new URL(req.url).search;
  try {
    const r = await oidcFinish(sso, callback, (await cookies()).get(OIDC_COOKIE)?.value);
    const res = await completeSsoSignIn(sso, r, r.next);
    res.cookies.delete({ name: OIDC_COOKIE, path: "/api/v1/sso" });
    return res;
  } catch (err) {
    log.warn("oidc callback rejected", { scope: "crumb/sso", workspaceId: sso.workspace.id, err: (err as Error).message });
    return NextResponse.redirect(`${appOrigin()}/login?sso_error=invalid_response`, 303);
  }
}
