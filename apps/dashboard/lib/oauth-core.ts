// OAuth 2.0 pieces with no I/O (RFC 6749 authorization code, RFC 7636 PKCE).
// lib/oauth.ts does the database side.
import { createHash, timingSafeEqual } from "node:crypto";
import { normalizeScopes, type Scope } from "./api-scopes";

export const CODE_TTL_S = 600;              // an authorization code lives 10 minutes
export const ACCESS_TTL_S = 3600;           // an access token, 1 hour
export const REFRESH_TTL_S = 90 * 86400;    // a refresh token, 90 days, rotated on use

/** "read write" (space-separated, RFC 6749 3.3) to known scopes. Empty means read. */
export function parseScopeParam(raw: string | null | undefined): Scope[] {
  const s = normalizeScopes((raw ?? "").split(/[\s,]+/).filter(Boolean));
  return s.length ? s : ["read"];
}

/**
 * Whether a redirect URI may be registered: https, or http on localhost for
 * development. No fragment (RFC 6749 3.1.2).
 */
export function validRedirectUri(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.hash) return false;
  if (u.protocol === "https:") return true;
  return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
}

/** Registered URIs must match exactly (no prefix or wildcard matching). */
export const redirectAllowed = (registered: readonly string[], asked: string) => registered.includes(asked);

// Who may register itself at /oauth/register (RFC 7591). Anyone can call that
// endpoint and pick any name, so a code only ever goes back to an AI app we
// know, or to a program on the person's own computer.
const SHARED_REDIRECT_HOSTS = ["claude.ai", "claude.com", "chatgpt.com"];

export function sharedRedirectUri(raw: string): boolean {
  if (raw.length > 500 || !validRedirectUri(raw)) return false;
  const u = new URL(raw);
  if (u.username || u.password) return false;
  return u.protocol === "http:" || (SHARED_REDIRECT_HOSTS.includes(u.hostname) && u.port === "");
}

/** Where the consent screen says the person will be sent. */
export function redirectPlace(uri: string): string {
  const u = new URL(uri);
  return u.protocol === "http:" ? "an app on this computer" : u.hostname;
}

/**
 * What a shared client gets. Never the admin scope, and settings only when an
 * admin switched it on at the consent screen: an app can't ask for it. An app
 * that names no scope gets read and write, because ChatGPT can leave the scope
 * out and would then see no tool that makes changes. The consent screen lists
 * both.
 */
export const sharedScopes = (raw: string | null | undefined, settings = false): Scope[] => {
  const asked = raw?.trim() ? parseScopeParam(raw).filter(x => x === "read" || x === "write") : ["read", "write"] as const;
  return [...(asked.length ? asked : ["read"] as const), ...(settings ? ["settings"] as const : [])];
};

/** May this sign-in offer "Change settings"? Not to ChatGPT: it has none of those tools while OpenAI reviews the listing. */
export const offersSettings = (redirectUri: string, isAdmin: boolean) => isAdmin && redirectPlace(redirectUri) !== "chatgpt.com";

export type AuthMethod = "none" | "client_secret_post" | "client_secret_basic";

/** What a registration request asks for, or why it is refused. */
export function parseRegistration(body: unknown):
  | { ok: true; name: string; redirectUris: string[]; authMethod: AuthMethod }
  | { ok: false; error: "invalid_redirect_uri"; description: string } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const uris = Array.isArray(b.redirect_uris) ? [...new Set(b.redirect_uris)] : [];
  if (!uris.length || uris.length > 10 || !uris.every((u): u is string => typeof u === "string" && sharedRedirectUri(u))) {
    return { ok: false, error: "invalid_redirect_uri", description: "redirect_uris must be on claude.ai, claude.com, chatgpt.com, or http on localhost. For other apps, an admin registers the app in Settings > API keys." };
  }
  // An app may ask for any method the metadata lists. Anything else becomes none,
  // which the answer says (RFC 7591 3.2.1 lets a server replace what was asked).
  const asked = b.token_endpoint_auth_method;
  const authMethod = asked === "client_secret_post" || asked === "client_secret_basic" ? asked : "none";
  const name = typeof b.client_name === "string" ? b.client_name.replace(/[^\p{L}\p{N} ._()-]/gu, "").trim().slice(0, 80) : "";
  return { ok: true, name: name || "AI assistant", redirectUris: uris, authMethod };
}

/** PKCE S256: base64url(sha256(verifier)) must equal the challenge. */
export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  const got = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const want = Buffer.from(challenge);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** The redirect back to the app, with the code or an error, and its state. */
export function redirectWith(uri: string, params: Record<string, string | null | undefined>): string {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, v);
  return u.toString();
}
