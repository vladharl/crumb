import "server-only";
import { SAML, ValidateInResponseTo, type Profile } from "@node-saml/node-saml";
import type { SsoWorkspace } from "./connection";
import { spUrls } from "./connection";

// Licensed under the Business Source License 1.1 (see ee/LICENSE).
//
// SAML 2.0, service-provider initiated (and IdP-initiated from a dashboard
// tile, since InResponseTo is checked only when present). Signature checks
// are node-saml's: the assertion must be signed with the IdP certificate the
// admin pasted, for Crumb's audience, within 5 minutes of clock skew.

// One instance per workspace and settings, so node-saml's in-memory
// InResponseTo cache survives between the login redirect and the ACS post.
const cache = new Map<string, SAML>();

export function samlFor(sso: SsoWorkspace): SAML {
  const c = sso.connection;
  const key = `${sso.workspace.id}:${c.updatedAt.getTime()}`;
  let saml = cache.get(key);
  if (!saml) {
    const urls = spUrls(sso.workspace.slug);
    saml = new SAML({
      issuer: urls.entityId,
      callbackUrl: urls.acs,
      entryPoint: c.samlSsoUrl ?? undefined,
      idpIssuer: c.samlEntityId ?? undefined,
      idpCert: c.samlCert ?? "",
      audience: urls.entityId,
      wantAssertionsSigned: true,
      wantAuthnResponseSigned: false,
      validateInResponseTo: ValidateInResponseTo.ifPresent,
      rejectReplayedAssertions: true, // in memory: Crumb runs one app instance
      acceptedClockSkewMs: 5 * 60 * 1000,
      identifierFormat: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
      disableRequestedAuthnContext: true,
    });
    for (const k of cache.keys()) if (k.startsWith(`${sso.workspace.id}:`)) cache.delete(k);
    cache.set(key, saml);
  }
  return saml;
}

const EMAIL_ATTRS = [
  "email",
  "mail",
  "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress",
  "urn:oid:0.9.2342.19200300.100.1.3",
];
const NAME_ATTRS = [
  "displayName",
  "http://schemas.microsoft.com/identity/claims/displayname",
  "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name",
  "name",
];

function firstString(p: Record<string, unknown>, keys: string[]): string | null {
  for (const k of keys) {
    const v = p[k];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (Array.isArray(v) && typeof v[0] === "string") return v[0];
  }
  return null;
}

// The signed-in person's email and name from a validated assertion: an email
// attribute, else a NameID that is an email address.
export function samlClaims(profile: Profile): { email: string | null; name: string | null } {
  const p = profile as unknown as Record<string, unknown>;
  const email = firstString(p, EMAIL_ATTRS) ?? (profile.nameID?.includes("@") ? profile.nameID : null);
  const given = firstString(p, ["givenName", "firstName", "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname"]);
  const family = firstString(p, ["sn", "lastName", "surname", "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname"]);
  const name = firstString(p, NAME_ATTRS) ?? ([given, family].filter(Boolean).join(" ") || null);
  return { email, name };
}

export function spMetadata(sso: SsoWorkspace): string {
  return samlFor(sso).generateServiceProviderMetadata(null, null);
}
