"use server";

import { revalidatePath } from "next/cache";
import { resolveTxt } from "node:dns/promises";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { db, scimTokens, ssoConnections, ssoDomains } from "@crumb/db";
import { requireSession } from "@/lib/auth";
import { scimEntitled, ssoEntitled } from "@/lib/sso-gate";
import { seal } from "@/lib/crypto-at-rest";
import { newScimToken } from "@/ee/lib/sso/scim";
import { cleanCert, normalizeDomain } from "@/ee/lib/sso/settings";

// Licensed under the Business Source License 1.1 (see ee/LICENSE).

type Result<T = undefined> = { ok: true; value?: T } | { ok: false; error: string };
const NOPE = { ok: false as const, error: "Only workspace admins on Enterprise can change SSO." };

async function admin(feature: "sso" | "scim" = "sso") {
  const s = await requireSession();
  if (s.user.role !== "admin") return null;
  if (!(feature === "sso" ? ssoEntitled : scimEntitled)(s.workspace)) return null;
  return s;
}
const done = () => revalidatePath("/settings/sso");

function httpsUrl(v: string | undefined): string | null {
  try {
    const u = new URL((v ?? "").trim());
    return u.protocol === "https:" ? u.toString().replace(/\/$/, "") : null;
  } catch { return null; }
}

export type ConnectionInput = {
  protocol: "saml" | "oidc";
  samlEntityId?: string; samlSsoUrl?: string; samlCert?: string;
  oidcIssuer?: string; oidcClientId?: string; oidcClientSecret?: string;
  jitRole: string;
};

export async function saveConnection(input: ConnectionInput): Promise<Result> {
  const s = await admin();
  if (!s) return NOPE;
  const jitRole = input.jitRole === "pm" ? "pm" : "viewer";
  const [prev] = await db.select().from(ssoConnections).where(eq(ssoConnections.workspaceId, s.workspace.id));
  let fields: Partial<typeof ssoConnections.$inferInsert>;
  if (input.protocol === "saml") {
    const sso = httpsUrl(input.samlSsoUrl);
    const entity = input.samlEntityId?.trim();
    const cert = input.samlCert?.trim() ? cleanCert(input.samlCert) : prev?.samlCert ?? null;
    if (!entity) return { ok: false, error: "Add the IdP entity ID." };
    if (!sso) return { ok: false, error: "The SSO URL must start with https://" };
    if (!cert) return { ok: false, error: "Paste the IdP signing certificate." };
    fields = { protocol: "saml", samlEntityId: entity, samlSsoUrl: sso, samlCert: cert, oidcIssuer: null, oidcClientId: null, oidcClientSecret: null };
  } else if (input.protocol === "oidc") {
    const issuer = httpsUrl(input.oidcIssuer);
    const clientId = input.oidcClientId?.trim();
    const secret = input.oidcClientSecret?.trim() ? seal(input.oidcClientSecret.trim()) : prev?.oidcClientSecret ?? null;
    if (!issuer) return { ok: false, error: "The issuer must start with https://" };
    if (!clientId) return { ok: false, error: "Add the client ID." };
    if (!secret) return { ok: false, error: "Add the client secret." };
    fields = { protocol: "oidc", oidcIssuer: issuer, oidcClientId: clientId, oidcClientSecret: secret, samlEntityId: null, samlSsoUrl: null, samlCert: null };
  } else return { ok: false, error: "Pick SAML or OIDC." };

  await db.insert(ssoConnections)
    .values({ workspaceId: s.workspace.id, protocol: input.protocol, ...fields, jitRole })
    .onConflictDoUpdate({ target: ssoConnections.workspaceId, set: { ...fields, jitRole, updatedAt: new Date() } });
  done();
  return { ok: true };
}

export async function removeConnection(): Promise<Result> {
  const s = await admin();
  if (!s) return NOPE;
  await db.delete(ssoConnections).where(eq(ssoConnections.workspaceId, s.workspace.id));
  done();
  return { ok: true };
}

export async function setEnforced(on: boolean): Promise<Result> {
  const s = await admin();
  if (!s) return NOPE;
  if (on) {
    const [d] = await db.select({ id: ssoDomains.id }).from(ssoDomains)
      .where(and(eq(ssoDomains.workspaceId, s.workspace.id), isNotNull(ssoDomains.verifiedAt))).limit(1);
    if (!d) return { ok: false, error: "Verify a domain first." };
  }
  const r = await db.update(ssoConnections).set({ enforced: on, updatedAt: new Date() })
    .where(eq(ssoConnections.workspaceId, s.workspace.id)).returning({ id: ssoConnections.id });
  if (!r.length) return { ok: false, error: "Set up a connection first." };
  done();
  return { ok: true };
}

export async function addDomain(raw: string): Promise<Result> {
  const s = await admin();
  if (!s) return NOPE;
  const domain = normalizeDomain(raw);
  if (!domain) return { ok: false, error: "Enter your company's email domain, like acme.com." };
  await db.insert(ssoDomains).values({ workspaceId: s.workspace.id, domain }).onConflictDoNothing();
  done();
  return { ok: true };
}

export async function verifyDomain(id: string): Promise<Result> {
  const s = await admin();
  if (!s) return NOPE;
  const [d] = await db.select().from(ssoDomains).where(and(eq(ssoDomains.id, id), eq(ssoDomains.workspaceId, s.workspace.id)));
  if (!d) return { ok: false, error: "Domain not found." };
  let records: string[] = [];
  try { records = (await resolveTxt(d.domain)).map(r => r.join("")); } catch { /* no records */ }
  if (!records.includes(`crumb-verify=${d.token}`)) return { ok: false, error: "The TXT record isn't there yet. DNS changes can take a few minutes." };
  try {
    await db.update(ssoDomains).set({ verifiedAt: new Date() }).where(eq(ssoDomains.id, d.id));
  } catch {
    return { ok: false, error: "Another workspace has already verified this domain." };
  }
  done();
  return { ok: true };
}

export async function removeDomain(id: string): Promise<Result> {
  const s = await admin();
  if (!s) return NOPE;
  await db.delete(ssoDomains).where(and(eq(ssoDomains.id, id), eq(ssoDomains.workspaceId, s.workspace.id)));
  const [left] = await db.select({ id: ssoDomains.id }).from(ssoDomains)
    .where(and(eq(ssoDomains.workspaceId, s.workspace.id), isNotNull(ssoDomains.verifiedAt))).limit(1);
  if (!left) await db.update(ssoConnections).set({ enforced: false }).where(eq(ssoConnections.workspaceId, s.workspace.id));
  done();
  return { ok: true };
}

export async function createScimToken(): Promise<Result<string>> {
  const s = await admin("scim");
  if (!s) return NOPE;
  const t = newScimToken();
  await db.insert(scimTokens).values({ workspaceId: s.workspace.id, tokenHash: t.hash, prefix: t.prefix, createdByWorkspaceUserId: s.user.id });
  done();
  return { ok: true, value: t.raw };
}

export async function revokeScimToken(id: string): Promise<Result> {
  const s = await admin("scim");
  if (!s) return NOPE;
  await db.update(scimTokens).set({ revokedAt: new Date() })
    .where(and(eq(scimTokens.id, id), eq(scimTokens.workspaceId, s.workspace.id), isNull(scimTokens.revokedAt)));
  done();
  return { ok: true };
}
