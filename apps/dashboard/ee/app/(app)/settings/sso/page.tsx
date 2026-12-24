import { may } from "@/lib/permissions";
import { and, desc, eq, isNull } from "drizzle-orm";
import { Card, CardHead } from "@crumb/ui";
import { customRoles, db, scimGroups, scimTokens, ssoConnections, ssoDomains } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { scimEntitled, ssoEntitled } from "@/lib/sso-gate";
import { isCloud } from "@/lib/tier";
import { license } from "@/lib/license";
import { formatDate } from "@/lib/timefmt";
import { spUrls } from "@/ee/lib/sso/connection";
import { ConnectionCard, DomainsCard, ScimCard } from "./SsoCards";

// Licensed under the Business Source License 1.1 (see ee/LICENSE).

export const dynamic = "force-dynamic";
export const metadata = { title: "SSO and SCIM · Settings" };

export default async function SsoSettings() {
  const { workspace, user } = await getActiveSession();
  const sso = ssoEntitled(workspace);
  const scim = scimEntitled(workspace);
  const lic = isCloud() ? null : license();
  const licenseNote = lic?.ok
    ? lic.expired
      ? `License for ${lic.payload.sub} expired. It stops working on ${formatDate(lic.graceEnds)}.`
      : `Licensed to ${lic.payload.sub} until ${formatDate(new Date(`${lic.payload.exp}T12:00:00Z`))}.`
    : null;
  if (!sso && !scim) {
    return (
      <Card>
        <CardHead title="Single sign-on and SCIM" />
        <div className="card-body col gap-2">
          <p className="text-sm muted" style={{ margin: 0 }}>
            SAML or OIDC sign-in and SCIM provisioning come with Enterprise.{" "}
            <a href="mailto:sales@localhostlabs.net?subject=Crumb%20Enterprise">Talk to us</a>
          </p>
          {lic && (
            <p className="text-xs muted" style={{ margin: 0 }}>
              {lic.ok ? "This license doesn't include SSO or SCIM."
                : lic.reason === "missing" ? <>Self-hosted: set <span className="mono">CRUMB_LICENSE_KEY</span> to your Enterprise key.</>
                : lic.reason === "expired" ? "Your Enterprise license has expired."
                : "Your Enterprise license key isn't valid."}
            </p>
          )}
        </div>
      </Card>
    );
  }
  const isAdmin = may(user, "security.manage");
  const [[conn], domains, tokens, groups, roles] = await Promise.all([
    db.select().from(ssoConnections).where(eq(ssoConnections.workspaceId, workspace.id)),
    db.select().from(ssoDomains).where(eq(ssoDomains.workspaceId, workspace.id)).orderBy(ssoDomains.createdAt),
    db.select({ id: scimTokens.id, prefix: scimTokens.prefix, lastUsedAt: scimTokens.lastUsedAt, createdAt: scimTokens.createdAt })
      .from(scimTokens).where(and(eq(scimTokens.workspaceId, workspace.id), isNull(scimTokens.revokedAt)))
      .orderBy(desc(scimTokens.createdAt)),
    db.select({ id: scimGroups.id, name: scimGroups.displayName, members: scimGroups.memberIds, roleKey: scimGroups.roleKey })
      .from(scimGroups).where(eq(scimGroups.workspaceId, workspace.id)).orderBy(scimGroups.displayName),
    db.select({ id: customRoles.id, name: customRoles.name }).from(customRoles)
      .where(and(eq(customRoles.workspaceId, workspace.id), isNull(customRoles.builtIn))).orderBy(customRoles.name),
  ]);
  const urls = spUrls(workspace.slug);
  return (
    <>
      {licenseNote && <p className="text-xs muted" style={{ margin: 0 }}>{licenseNote}</p>}
      {sso && <ConnectionCard
        isAdmin={isAdmin}
        urls={urls}
        hasVerified={domains.some(d => d.verifiedAt)}
        initial={conn ? {
          protocol: conn.protocol === "oidc" ? "oidc" : "saml",
          samlEntityId: conn.samlEntityId ?? "", samlSsoUrl: conn.samlSsoUrl ?? "", hasCert: !!conn.samlCert,
          oidcIssuer: conn.oidcIssuer ?? "", oidcClientId: conn.oidcClientId ?? "", hasSecret: !!conn.oidcClientSecret,
          jitRole: conn.jitRole ?? "viewer", enforced: conn.enforced,
        } : null}
      />}
      {sso && <DomainsCard
        isAdmin={isAdmin}
        domains={domains.map(d => ({ id: d.id, domain: d.domain, token: d.token, verified: !!d.verifiedAt }))}
      />}
      {scim && <ScimCard
        isAdmin={isAdmin}
        base={urls.scimBase}
        tokens={tokens.map(t => ({ id: t.id, prefix: t.prefix, lastUsedAt: t.lastUsedAt?.toISOString() ?? null, createdAt: t.createdAt.toISOString() }))}
        groups={groups.map(g => ({ id: g.id, name: g.name, members: g.members.length, roleKey: g.roleKey ?? "" }))}
        roles={roles.map(r => ({ value: `custom:${r.id}`, label: r.name }))}
      />}
    </>
  );
}
