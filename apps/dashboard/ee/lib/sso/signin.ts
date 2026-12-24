import "server-only";
import { NextResponse } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { db, workspaceUsers } from "@crumb/db";
import { auditSession, createSession, safeNextPath, SESSION_COOKIE } from "@/lib/auth";
import { recordAudit } from "@/lib/audit";
import { log } from "@/lib/log";
import { appOrigin, emailAllowed, type SsoWorkspace } from "./connection";

// Licensed under the Business Source License 1.1 (see ee/LICENSE).
//
// The last step of every SSO sign-in, SAML or OIDC: the identity provider
// vouched for `email`. Find the teammate (or create them, when the
// connection allows just-in-time sign-up), refuse someone the IdP turned
// off, then start a normal Crumb session.

export type SsoFailure = "email_missing" | "domain_not_verified" | "not_provisioned" | "deactivated";

function initialsOf(name: string, email: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const s = parts.length >= 2 ? parts[0][0] + parts[parts.length - 1][0] : (parts[0] ?? email).slice(0, 2);
  return s.toUpperCase();
}

export async function completeSsoSignIn(
  sso: SsoWorkspace,
  claims: { email: string | null | undefined; name?: string | null },
  next: string | null,
): Promise<NextResponse> {
  const email = claims.email?.trim().toLowerCase() ?? "";
  const fail = (reason: SsoFailure) => {
    log.warn("sso sign-in refused", { scope: "crumb/sso", workspaceId: sso.workspace.id, reason });
    return NextResponse.redirect(`${appOrigin()}/login?sso_error=${reason}`, 303);
  };
  if (!email.includes("@")) return fail("email_missing");
  if (!emailAllowed(email, sso.domains)) return fail("domain_not_verified");

  let [user] = await db.select().from(workspaceUsers)
    .where(and(eq(workspaceUsers.workspaceId, sso.workspace.id), sql`lower(${workspaceUsers.email}) = ${email}`))
    .limit(1);
  if (user?.deactivatedAt || (user?.accessEndsAt && user.accessEndsAt <= new Date())) return fail("deactivated");
  if (!user) {
    const role = sso.connection.jitRole;
    if (!role) return fail("not_provisioned");
    const name = claims.name?.trim() || email.split("@")[0];
    [user] = await db.insert(workspaceUsers)
      .values({ workspaceId: sso.workspace.id, email, name, role, initials: initialsOf(name, email) })
      .onConflictDoNothing()
      .returning();
    if (!user) return fail("not_provisioned");
    log.info("sso user created", { scope: "crumb/sso", workspaceId: sso.workspace.id, workspaceUserId: user.id, role });
    await recordAudit(sso.workspace.id, {
      action: "sso.user_provisioned", actor: { type: "system", label: `SSO (${sso.connection.protocol.toUpperCase()})` },
      target: { type: "member", id: user.id, label: `${user.name} <${user.email}>` }, meta: { role },
    });
  }

  const { cookieValue, expiresAt } = await createSession(sso.workspace.id, user.id);
  await auditSession(sso.workspace.id, user.id, "auth.signed_in", { method: sso.connection.protocol });
  const res = NextResponse.redirect(`${appOrigin()}${safeNextPath(next) ?? "/inbox"}`, 303);
  res.cookies.set(SESSION_COOKIE, cookieValue, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    expires: expiresAt,
    path: "/",
  });
  log.info("sso sign-in", { scope: "crumb/sso", workspaceId: sso.workspace.id, workspaceUserId: user.id });
  return res;
}
