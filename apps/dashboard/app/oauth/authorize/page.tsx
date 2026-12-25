import { redirect } from "next/navigation";
import { BrandMark, BrandName } from "@crumb/ui";
import { getSession } from "@/lib/auth";
import { isDemo } from "@/lib/demo";
import { findClient } from "@/lib/oauth";
import { log } from "@/lib/log";
import { may } from "@/lib/permissions";
import { parseScopeParam, redirectAllowed, redirectPlace, redirectWith, sharedScopes, offersSettings } from "@/lib/oauth-core";
import { SCOPES } from "@/lib/api-scopes";
import { ConsentButtons } from "./ConsentButtons";

export const dynamic = "force-dynamic";
export const metadata = { title: "Connect an app" };

type SP = Record<string, string | undefined>;

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main style={{ background: "var(--cream)", minHeight: "100dvh", display: "grid", placeItems: "center", padding: 16 }}>
      <div className="card" style={{ width: 420, maxWidth: "calc(100vw - 32px)", padding: 28 }}>
        <div className="col gap-4">
          <div className="row gap-3 center">
            <BrandMark width={36} height={36} />
            <BrandName height={19} />
          </div>
          <hr className="divider" />
          {children}
        </div>
      </div>
    </main>
  );
}

/** GET /oauth/authorize: the consent screen (RFC 6749 4.1.1, PKCE S256). */
export default async function AuthorizePage(props: { searchParams: Promise<SP> }) {
  const sp = await props.searchParams;
  const client = sp.client_id ? await findClient(sp.client_id) : null;
  // A bad client or redirect URI is shown here, never redirected (RFC 6749 4.1.2.1).
  if (!client || !sp.redirect_uri || !redirectAllowed(client.redirectUris, sp.redirect_uri)) {
    return <Shell><h1 className="display" style={{ fontSize: 20, margin: 0 }}>This app link is not valid</h1><p className="text-sm muted" style={{ margin: 0 }}>The app is unknown, or it asked to return to an address its admin did not register.</p></Shell>;
  }
  const back = (params: Record<string, string>) => redirectWith(sp.redirect_uri!, { ...params, state: sp.state });
  if (sp.response_type !== "code") redirect(back({ error: "unsupported_response_type" }));
  if (sp.code_challenge && sp.code_challenge_method !== "S256") redirect(back({ error: "invalid_request", error_description: "code_challenge_method must be S256" }));
  // A shared client may have no secret, so PKCE is what proves the code is its own.
  if (!client.workspaceId && !sp.code_challenge) redirect(back({ error: "invalid_request", error_description: "code_challenge is required" }));

  const session = await getSession();
  // Someone who opened the demo first signs in to their own workspace here.
  if (!session || isDemo(session.workspace)) {
    const here = "/oauth/authorize?" + new URLSearchParams(Object.entries(sp).filter((e): e is [string, string] => typeof e[1] === "string")).toString();
    redirect(`/login?next=${encodeURIComponent(here)}`);
  }
  const { workspace, user } = session;
  if (client.workspaceId && workspace.id !== client.workspaceId) {
    return <Shell><h1 className="display" style={{ fontSize: 20, margin: 0 }}>Wrong workspace</h1><p className="text-sm muted" style={{ margin: 0 }}>“{client.name}” is registered in another Crumb workspace. Sign in to that workspace to connect it.</p></Shell>;
  }
  const scopes = client.workspaceId ? parseScopeParam(sp.scope) : sharedScopes(sp.scope);
  log.info("oauth.consent_shown", { app: client.name, asked: String(sp.scope ?? "unset").slice(0, 100), scopes: scopes.join(" ") });
  return (
    <Shell>
      <h1 className="display" style={{ fontSize: 20, lineHeight: 1.25, margin: 0 }}>Connect “{client.name}” to {workspace.name}?</h1>
      <div className="col gap-2">
        <span className="text-sm">It will act as you ({user.email}) and can:</span>
        <ul className="text-sm" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.6 }}>
          {SCOPES.filter(s => scopes.includes(s.key)).map(s => <li key={s.key}>{s.hint}</li>)}
        </ul>
        {!client.workspaceId && <span className="text-sm">You will go back to <strong>{redirectPlace(sp.redirect_uri)}</strong>.</span>}
        <span className="text-xs muted">It can never do more than your role allows. Disconnect it any time in Settings &gt; API keys.</span>
      </div>
      <ConsentButtons
        clientId={client.clientId}
        redirectUri={sp.redirect_uri}
        scope={scopes.join(" ")}
        state={sp.state ?? null}
        codeChallenge={sp.code_challenge ?? null}
        settings={!client.workspaceId && offersSettings(sp.redirect_uri, may(user, "settings.manage"))}
      />
    </Shell>
  );
}
