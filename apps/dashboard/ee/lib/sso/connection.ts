import "server-only";
import { eq } from "drizzle-orm";
import { db, ssoConnections, ssoDomains, workspaces, type SsoConnection, type Workspace } from "@crumb/db";
import { ssoEntitled } from "@/lib/sso-gate";

// Licensed under the Business Source License 1.1 (see ee/LICENSE).
//
// The service provider side of a workspace's SSO connection: Crumb's URLs
// that the identity provider is configured with, and the lookups the
// sign-in routes share.

export function appOrigin(): string {
  return (process.env.CRUMB_APP_URL?.trim() || "http://localhost:3000").replace(/\/+$/, "");
}

export function spUrls(slug: string) {
  const base = `${appOrigin()}/api/v1/sso/${encodeURIComponent(slug)}`;
  return {
    entityId: `${base}/saml/metadata`,
    acs: `${base}/saml/acs`,
    metadata: `${base}/saml/metadata`,
    oidcRedirect: `${base}/oidc/callback`,
    login: `${base}/login`,
    scimBase: `${appOrigin()}/api/scim/v2`,
  };
}

export type SsoWorkspace = { workspace: Workspace; connection: SsoConnection; domains: string[] };

// The workspace by slug with its connection and verified domains, or null
// when it has no connection or no entitlement.
export async function loadSso(slug: string): Promise<SsoWorkspace | null> {
  const [row] = await db
    .select({ workspace: workspaces, connection: ssoConnections })
    .from(workspaces)
    .innerJoin(ssoConnections, eq(ssoConnections.workspaceId, workspaces.id))
    .where(eq(workspaces.slug, slug))
    .limit(1);
  if (!row || !ssoEntitled(row.workspace)) return null;
  const domains = (await db.select({ domain: ssoDomains.domain, verifiedAt: ssoDomains.verifiedAt })
    .from(ssoDomains).where(eq(ssoDomains.workspaceId, row.workspace.id)))
    .filter(d => d.verifiedAt).map(d => d.domain);
  return { ...row, domains };
}

// An email an identity provider may sign in for this workspace: its domain
// must be one the workspace verified, so a misconfigured or hostile IdP
// can't assert someone else's address.
export function emailAllowed(email: string, domains: string[]): boolean {
  const d = email.trim().toLowerCase().split("@")[1];
  return !!d && domains.includes(d);
}
