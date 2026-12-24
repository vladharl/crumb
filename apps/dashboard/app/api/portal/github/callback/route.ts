import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { originFromHeaders } from "@/lib/origin";
import { noreplyEmail } from "@/lib/integrations/github-ingest";
import { githubStateSlug, portalWorkspace, readGithubState, upsertPortalUser } from "@/lib/portal/server";
import { log } from "@/lib/log";
import { pickedLocaleFrom } from "@/lib/i18n/server";
import { setSession } from "@/app/[slug]/ideas/session";

export const dynamic = "force-dynamic";

const GH_NONCE_COOKIE = "crumb_portal_gh";
const gh = (token: string, path: string) => fetch(`https://api.github.com${path}`, {
  headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
});

// GitHub's answer to the portal's "Sign in with GitHub". The person is known
// by their primary verified email when the App may read it, else by their
// GitHub noreply address, so they match the same person's GitHub issues.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code");
  const slug = githubStateSlug(state);
  const ws = slug ? await portalWorkspace(slug) : null;
  const origin = originFromHeaders(req.headers) ?? url.origin;
  if (!ws) return new NextResponse("Not found", { status: 404 });
  const ok = readGithubState(ws, state, (await cookies()).get(GH_NONCE_COOKIE)?.value);
  const back = new URL(ok?.next.startsWith(`/${ws.slug}/ideas`) ? ok.next : `/${ws.slug}/ideas`, origin);
  const fail = () => { back.searchParams.set("signin", "expired"); return NextResponse.redirect(back, 303); };
  const clientId = process.env.GITHUB_APP_CLIENT_ID?.trim();
  const clientSecret = process.env.GITHUB_APP_CLIENT_SECRET?.trim();
  if (!ok || !code || !clientId || !clientSecret) return fail();
  try {
    const t = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST", headers: { accept: "application/json" },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code }),
    });
    const token = ((await t.json()) as { access_token?: string }).access_token;
    if (!token) return fail();
    const me = (await (await gh(token, "/user")).json()) as { id: number; login: string; name: string | null };
    if (!me?.id) return fail();
    let email = noreplyEmail({ id: me.id, login: me.login });
    const emails = await gh(token, "/user/emails");
    if (emails.ok) {
      const primary = ((await emails.json()) as Array<{ email: string; primary: boolean; verified: boolean }>).find(e => e.primary && e.verified);
      if (primary) email = primary.email.toLowerCase();
    }
    const id = await upsertPortalUser(ws, email, me.name || me.login, undefined, { locale: pickedLocaleFrom(req) });
    await setSession(ws, id);
    const res = NextResponse.redirect(back, 303);
    res.cookies.delete(GH_NONCE_COOKIE);
    return res;
  } catch (err) {
    log.warn("portal github sign-in failed", { scope: "crumb/portal", err: String(err) });
    return fail();
  }
}
