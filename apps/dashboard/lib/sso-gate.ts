import "server-only";
import { and, eq, isNotNull } from "drizzle-orm";
import { db, ssoConnections, ssoDomains, workspaces } from "@crumb/db";
import { isCloud } from "@/lib/tier";

// The open-core side of single sign-on: who gets it, and where an email
// address should sign in. The SSO flows themselves live in ee/ (BSL) and
// ship only in the cloud build; this file only reads the tables, so the
// sign-in page can send a verified domain to its identity provider.
//
// Entitled: a cloud build (the ee routes exist), on Crumb Cloud, for a
// workspace on an Enterprise contract (workspaces.enterprise).
// ponytail: self-hosted Enterprise gets SSO with a license key once the
// edition decision lands; until then self-host has none.

export const SSO_BUILT = process.env.NEXT_PUBLIC_CRUMB_EDITION === "cloud";

export function ssoEntitled(ws: { enterprise: boolean }): boolean {
  return SSO_BUILT && isCloud() && ws.enterprise;
}

export function emailDomain(email: string): string {
  return email.trim().toLowerCase().split("@")[1] ?? "";
}

export type SsoRoute = { workspaceId: string; slug: string; enforced: boolean };

// The workspace whose identity provider signs this address in: its domain is
// verified there and the workspace has a connection and the entitlement.
export async function ssoRouteFor(email: string): Promise<SsoRoute | null> {
  const domain = emailDomain(email);
  if (!domain || !SSO_BUILT) return null;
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
