import "server-only";
import { and, eq, isNotNull } from "drizzle-orm";
import { db, ssoConnections, ssoDomains, workspaces } from "@crumb/db";
import { isCloud } from "@/lib/tier";
import { licensed } from "@/lib/license";

// The open-core side of single sign-on: who gets it, and where an email
// address should sign in. The SSO and SCIM flows live in ee/ (BSL) and ship
// in every build; this file only reads the tables, so the sign-in page can
// send a verified domain to its identity provider.
//
// Entitled, on Crumb Cloud: a workspace on an Enterprise contract
// (workspaces.enterprise). Self-hosted: the whole install, with a valid
// CRUMB_LICENSE_KEY that lists the feature (lib/license).

export function ssoEntitled(ws: { enterprise: boolean }): boolean {
  return isCloud() ? ws.enterprise : licensed("sso");
}

export function scimEntitled(ws: { enterprise: boolean }): boolean {
  return isCloud() ? ws.enterprise : licensed("scim");
}

export function emailDomain(email: string): string {
  return email.trim().toLowerCase().split("@")[1] ?? "";
}

export type SsoRoute = { workspaceId: string; slug: string; enforced: boolean };

// The workspace whose identity provider signs this address in: its domain is
// verified there and the workspace has a connection and the entitlement.
export async function ssoRouteFor(email: string): Promise<SsoRoute | null> {
  const domain = emailDomain(email);
  if (!domain) return null;
  const [row] = await db
    .select({ workspaceId: workspaces.id, slug: workspaces.slug, enterprise: workspaces.enterprise, enforced: ssoConnections.enforced })
    .from(ssoDomains)
    .innerJoin(workspaces, eq(workspaces.id, ssoDomains.workspaceId))
    .innerJoin(ssoConnections, eq(ssoConnections.workspaceId, ssoDomains.workspaceId))
    .where(and(eq(ssoDomains.domain, domain), isNotNull(ssoDomains.verifiedAt)))
    .limit(1);
  if (!row || !ssoEntitled(row)) return null;
  return { workspaceId: row.workspaceId, slug: row.slug, enforced: row.enforced };
}
