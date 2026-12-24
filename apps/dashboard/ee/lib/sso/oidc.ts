import "server-only";
import * as client from "openid-client";
import { open as unseal, seal } from "@/lib/crypto-at-rest";
import { publicFetch } from "@/lib/public-fetch";
import { spUrls, type SsoWorkspace } from "./connection";

// Licensed under the Business Source License 1.1 (see ee/LICENSE).
//
// OpenID Connect, authorization code flow with PKCE, state and nonce
// (openid-client does the checks: issuer, audience, signature, expiry,
// nonce). The state, nonce and PKCE verifier ride in a short-lived cookie,
// sealed with the app's encryption key.

export const OIDC_COOKIE = "crumb_sso_oidc";
const COOKIE_TTL_S = 10 * 60;

const configs = new Map<string, { at: number; config: client.Configuration }>();

async function configFor(sso: SsoWorkspace): Promise<client.Configuration> {
  const c = sso.connection;
  const key = `${sso.workspace.id}:${c.updatedAt.getTime()}`;
  const hit = configs.get(key);
  if (hit && Date.now() - hit.at < 60 * 60 * 1000) return hit.config;
  const secret = c.oidcClientSecret ? unseal(c.oidcClientSecret) : undefined;
  const config = await client.discovery(new URL(c.oidcIssuer ?? ""), c.oidcClientId ?? "", secret, undefined, {
    // The issuer is an address the workspace typed in.
    [client.customFetch]: (url, init) => publicFetch(url, init as RequestInit),
  });
  configs.set(key, { at: Date.now(), config });
  return config;
}

export async function oidcStart(sso: SsoWorkspace, next: string | null, loginHint: string | null) {
  const config = await configFor(sso);
  const verifier = client.randomPKCECodeVerifier();
  const state = client.randomState();
  const nonce = client.randomNonce();
  const params: Record<string, string> = {
    redirect_uri: spUrls(sso.workspace.slug).oidcRedirect,
    scope: "openid email profile",
    code_challenge: await client.calculatePKCECodeChallenge(verifier),
    code_challenge_method: "S256",
    state,
    nonce,
  };
  if (loginHint) params.login_hint = loginHint;
  const cookie = seal(JSON.stringify({ ws: sso.workspace.id, verifier, state, nonce, next, at: Date.now() }));
  return { url: client.buildAuthorizationUrl(config, params).href, cookie, maxAge: COOKIE_TTL_S };
}

export async function oidcFinish(sso: SsoWorkspace, callbackUrl: URL, sealed: string | undefined) {
  if (!sealed) throw new Error("oidc_state_missing");
  const st = JSON.parse(unseal(sealed)) as { ws: string; verifier: string; state: string; nonce: string; next: string | null; at: number };
  if (st.ws !== sso.workspace.id || Date.now() - st.at > COOKIE_TTL_S * 1000) throw new Error("oidc_state_stale");
  const config = await configFor(sso);
  const tokens = await client.authorizationCodeGrant(config, callbackUrl, {
    pkceCodeVerifier: st.verifier,
    expectedState: st.state,
    expectedNonce: st.nonce,
    idTokenExpected: true,
  });
  const claims = tokens.claims();
  // An unverified email claim is not proof of the address.
  const email = claims?.email_verified === false ? null : (typeof claims?.email === "string" ? claims.email : null);
  const name = typeof claims?.name === "string" ? claims.name : null;
  return { email, name, next: st.next };
}
