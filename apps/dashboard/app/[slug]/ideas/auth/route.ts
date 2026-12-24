import { NextResponse } from "next/server";
import { verify } from "@/lib/jwt";
import { portalWorkspace, readSignInToken, upsertPortalUser } from "@/lib/portal/server";
import { publicContext } from "@/lib/public-base";
import { setSession } from "../session";
import { pickedLocaleFrom } from "@/lib/i18n/server";
import { isDemo } from "@/lib/demo";

export const dynamic = "force-dynamic";

// Sign-in for the ideas portal, two ways:
//   ?t=<token>  the emailed link (lib/portal/server signInToken)
//   ?jwt=<jwt>  a handoff from the vendor's own app, signed with the same
//               workspace secret the widget uses, so a signed-in customer
//               lands signed in (sub = email, name, account_name).
// Either way the person goes on to ?next (a page of this portal) or the list.
export async function GET(req: Request, props: { params: Promise<{ slug: string }> }) {
  const params = await props.params;
  const url = new URL(req.url);
  const ws = await portalWorkspace(params.slug);
  if (!ws) return new NextResponse("Not found", { status: 404 });
  const next = url.searchParams.get("next") ?? "";
  const { base, origin } = await publicContext(ws.slug);
  const back = new URL(next.startsWith(`${base}/ideas`) ? next : `${base}/ideas`, origin ?? url);

  // Nobody signs in to the public demo, so no visitor's words end up on it.
  if (isDemo(ws)) return NextResponse.redirect(back, 303);

  let who: { email: string; name: string; account?: string; locale?: string } | null = null;
  const t = url.searchParams.get("t");
  const jwt = url.searchParams.get("jwt");
  if (t) who = readSignInToken(ws, t);
  else if (jwt) {
    const r = verify(jwt, ws.signingSecret);
    if (r.ok && r.claims.iss === ws.slug) who = { email: r.claims.sub, name: r.claims.name ?? "", account: r.claims.account_name, locale: r.claims.locale };
  }
  if (!who) {
    back.searchParams.set("signin", "expired");
    return NextResponse.redirect(back, 303);
  }
  const id = await upsertPortalUser(ws, who.email, who.name, who.account,
    who.locale ? { locale: who.locale, claimed: true } : { locale: pickedLocaleFrom(req) });
  await setSession(ws, id);
  return NextResponse.redirect(back, 303);
}
