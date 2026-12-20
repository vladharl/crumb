import { and, desc, eq, isNull } from "drizzle-orm";
import { Card, CardHead } from "@crumb/ui";
import { db, scimTokens, ssoConnections, ssoDomains } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { ssoEntitled } from "@/lib/sso-gate";
import { spUrls } from "@/ee/lib/sso/connection";
import { ConnectionCard, DomainsCard, ScimCard } from "./SsoCards";

// Licensed under the Business Source License 1.1 (see ee/LICENSE).

export const dynamic = "force-dynamic";
export const metadata = { title: "SSO and SCIM · Settings" };

export default async function SsoSettings() {
  const { workspace, user } = await getActiveSession();
  if (!ssoEntitled(workspace)) {
    return (
      <Card>
        <CardHead title="Single sign-on and SCIM" />
        <div className="card-body">
          <p className="text-sm muted" style={{ margin: 0 }}>
            SAML or OIDC sign-in and SCIM provisioning come with Enterprise.{" "}
            <a href="mailto:sales@localhostlabs.net?subject=Crumb%20Enterprise">Talk to us</a>
          </p>
        </div>
      </Card>
    );
  }
  const isAdmin = user.role === "admin";
  const [[conn], domains, tokens] = await Promise.all([
    db.select().from(ssoConnections).where(eq(ssoConnections.workspaceId, workspace.id)),
    db.select().from(ssoDomains).where(eq(ssoDomains.workspaceId, workspace.id)).orderBy(ssoDomains.createdAt),
    db.select({ id: scimTokens.id, prefix: scimTokens.prefix, lastUsedAt: scimTokens.lastUsedAt, createdAt: scimTokens.createdAt })
      .from(scimTokens).where(and(eq(scimTokens.workspaceId, workspace.id), isNull(scimTokens.revokedAt)))
      .orderBy(desc(scimTokens.createdAt)),
  ]);
  const urls = spUrls(workspace.slug);
  return (
    <>
      <ConnectionCard
        isAdmin={isAdmin}
        urls={urls}
        hasVerified={domains.some(d => d.verifiedAt)}
        initial={conn ? {
          protocol: conn.protocol === "oidc" ? "oidc" : "saml",
          samlEntityId: conn.samlEntityId ?? "", samlSsoUrl: conn.samlSsoUrl ?? "", hasCert: !!conn.samlCert,
          oidcIssuer: conn.oidcIssuer ?? "", oidcClientId: conn.oidcClientId ?? "", hasSecret: !!conn.oidcClientSecret,
          jitRole: conn.jitRole === "pm" ? "pm" : "viewer", enforced: conn.enforced,
        } : null}
      />
      <DomainsCard
        isAdmin={isAdmin}
        domains={domains.map(d => ({ id: d.id, domain: d.domain, token: d.token, verified: !!d.verifiedAt }))}
      />
      <ScimCard
        isAdmin={isAdmin}
        base={urls.scimBase}
        tokens={tokens.map(t => ({ id: t.id, prefix: t.prefix, lastUsedAt: t.lastUsedAt?.toISOString() ?? null, createdAt: t.createdAt.toISOString() }))}
      />
    </>
  );
}
