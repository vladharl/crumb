import { auditAs } from "./audit-server";
import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
// Next 14 has no public API for the request URL in server code. This is the
// per-request store its own headers()/redirect() read; `urlPathname` is the
// requested path plus query.
import { staticGenerationAsyncStorage } from "next/dist/client/components/static-generation-async-storage.external";
import { randomBytes, createHash } from "node:crypto";
import { and, eq, gt, isNull, lt } from "drizzle-orm";
import {
  customRoles, db, magicTokens, sessions, workspaces, workspaceUsers,
  type Workspace, type WorkspaceUser,
} from "@crumb/db";
import { sendMagicLink } from "./email";
import { isDemo } from "./demo";
import { ssoRouteFor } from "./sso-gate";
import { demoAllow, extraOf, hasAccess, permsOf, theirRole } from "./permissions-db";
import type { Perms } from "./permissions";

export const SESSION_COOKIE = "crumb_session";
const SESSION_TTL_DAYS = 7;
const TOKEN_TTL_MIN = 20;

export type Session = {
  workspace: Workspace;
  user: SessionUser;
};

/** The signed-in teammate, with what they may do right now. */
export type SessionUser = WorkspaceUser & { perms: Perms };

function hashCookie(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

// ─── session reads ─────────────────────────────────────────
// Memoized per request: the (app) layout and every page that calls
// getActiveSession()/requireSession() would otherwise each run this 3-table
// session join. cache() collapses them to one query per render pass (the
// cookie can't change mid-request), saving a DB round trip on every
// authenticated render — including each thread open.
const loadSession = cache(async function loadSession(): Promise<Session | null> {
  const cookie = cookies().get(SESSION_COOKIE)?.value;
  if (!cookie) return null;
  const tokenHash = hashCookie(cookie);

  const [row] = await db
    .select({
      workspace: workspaces,
      user: workspaceUsers,
      custom: customRoles,
      extra: extraOf,
      sessionId: sessions.id,
      expiresAt: sessions.expiresAt,
    })
    .from(sessions)
    .innerJoin(workspaces,     eq(workspaces.id,     sessions.workspaceId))
    .innerJoin(workspaceUsers, eq(workspaceUsers.id, sessions.workspaceUserId))
    .leftJoin(customRoles, theirRole())
    .where(and(
      eq(sessions.tokenHash, tokenHash),
      gt(sessions.expiresAt, new Date()),
      // Turned off by the identity provider (SCIM), or past their end date.
      hasAccess(),
    ))
    .limit(1);

  if (!row) return null;
  const perms = permsOf(row.user, row.custom, [...row.extra, ...demoAllow(row.workspace)]);
  return { workspace: row.workspace, user: { ...row.user, perms } };
});

/**
 * The public demo is read-only: no server action runs as its visitor, except
 * one that asks for `demoReads`. Pass it only from an action that writes
 * nothing, sends nothing and calls no other service
 * (tests/unit/demo-reads.test.ts lists them).
 */
export async function getSession(opts: { demoReads?: true } = {}): Promise<Session | null> {
  const s = await loadSession();
  if (s && !opts.demoReads && isDemo(s.workspace) && headers().get("next-action")) throw new Error("demo_read_only");
  return s;
}

export async function requireSession(opts: { demoReads?: true } = {}): Promise<Session> {
  const s = await getSession(opts);
  if (!s) {
    // Come back to the page that was asked for once signed in.
    // ponytail: reads a Next 14 internal; if an upgrade drops it, this falls
    // back to plain /login. Switch to a middleware-set request header then.
    const next = safeNextPath(staticGenerationAsyncStorage.getStore()?.urlPathname);
    redirect(next ? `/login?next=${encodeURIComponent(next)}` : "/login");
  }
  return s;
}

// Where sign-in may send someone afterwards: a path on this origin, or null
// (the inbox). Refuses "//host", "/\host", schemes, and control characters
// (browsers drop tabs and newlines, so "/\t/host" reads as "//host"), checks
// the path again once "." and ".." are resolved, and never lands back on the
// sign-in pages. Next's RSC cache-buster (_rsc) is dropped.
export function safeNextPath(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.startsWith("/") || raw.startsWith("//") || /[\\\x00-\x1f\x7f]/.test(raw)) {
    return null;
  }
  const url = new URL(raw, "http://n");
  if (url.pathname.startsWith("//") || /^\/log(in|out)(\/|$)/.test(url.pathname)) return null;
  url.searchParams.delete("_rsc");
  return url.pathname + url.search + url.hash;
}

// ─── magic link issue + consume ────────────────────────────
export async function issueMagicLink(
  email: string,
  origin: string,
  next: string | null = null,
): Promise<{ delivered: boolean }> {
  const [user] = await db
    .select()
    .from(workspaceUsers)
    .where(eq(workspaceUsers.email, email.trim().toLowerCase()))
    .limit(1);

  // No-account-found: still return "delivered" so we don't leak existence.
  // The same for someone the identity provider turned off, and for a
  // non-admin whose workspace requires SSO (owners and admins keep the magic link, so a
  // broken identity provider can't lock the workspace out).
  if (!user || user.deactivatedAt || (user.accessEndsAt && user.accessEndsAt <= new Date())) return { delivered: true };
  const sso = await ssoRouteFor(user.email);
  if (sso?.enforced && sso.workspaceId === user.workspaceId && user.role !== "admin") return { delivered: true };

  const [ws] = await db
    .select({ name: workspaces.name })
    .from(workspaces)
    .where(eq(workspaces.id, user.workspaceId))
    .limit(1);

  // Clean up any pending tokens for this user before issuing a fresh one.
  await db
    .delete(magicTokens)
    .where(and(
      eq(magicTokens.workspaceUserId, user.id),
      isNull(magicTokens.consumedAt),
    ));

  const token = randomToken(24);
  await db.insert(magicTokens).values({
    workspaceId: user.workspaceId,
    workspaceUserId: user.id,
    token,
    expiresAt: new Date(Date.now() + TOKEN_TTL_MIN * 60 * 1000),
  });

  // Opening the link only shows a Continue page (GET /login/verify spends
  // nothing); `next` rides along so sign-in lands where they were headed.
  const query = new URLSearchParams({ token });
  if (next) query.set("next", next);
  const link = `${origin}/login/verify?${query}`;
  await sendMagicLink({
    to: user.email,
    link,
    ttlMinutes: TOKEN_TTL_MIN,
    workspaceName: ws?.name,
  });

  return { delivered: true };
}

export type ConsumeResult =
  | { ok: true; cookieValue: string; expiresAt: Date }
  | { ok: false; error: "not_found" | "expired" | "consumed" };

export async function consumeMagicToken(token: string): Promise<ConsumeResult> {
  if (!token) return { ok: false, error: "not_found" };

  const [row] = await db
    .select()
    .from(magicTokens)
    .where(eq(magicTokens.token, token))
    .limit(1);

  if (!row) return { ok: false, error: "not_found" };
  if (row.consumedAt) return { ok: false, error: "consumed" };
  if (row.expiresAt.getTime() < Date.now()) return { ok: false, error: "expired" };

  // Mark consumed first; if anything below fails we'd rather fail-closed than
  // leave a re-usable token in the wild. Claimed in one statement, so of two
  // requests racing on the same link only one gets a session.
  const [claimed] = await db
    .update(magicTokens)
    .set({ consumedAt: new Date() })
    .where(and(eq(magicTokens.id, row.id), isNull(magicTokens.consumedAt)))
    .returning({ id: magicTokens.id });
  if (!claimed) return { ok: false, error: "consumed" };

  const cookieValue = randomToken(32);
  const tokenHash = hashCookie(cookieValue);
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);

  await db.insert(sessions).values({
    workspaceId: row.workspaceId,
    workspaceUserId: row.workspaceUserId,
    tokenHash,
    expiresAt,
  });
  await auditSession(row.workspaceId, row.workspaceUserId, "auth.signed_in", { method: "email_link" });

  return { ok: true, cookieValue, expiresAt };
}

// Create a session for a specific user — used by onboarding & invite-accept
// where we don't go through the magic-link verify endpoint.
export async function createSession(
  workspaceId: string,
  workspaceUserId: string,
): Promise<{ cookieValue: string; expiresAt: Date }> {
  const cookieValue = randomToken(32);
  const tokenHash = hashCookie(cookieValue);
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);
  await db.insert(sessions).values({
    workspaceId,
    workspaceUserId,
    tokenHash,
    expiresAt,
  });
  return { cookieValue, expiresAt };
}

export async function destroySession(): Promise<void> {
  const cookie = cookies().get(SESSION_COOKIE)?.value;
  if (cookie) {
    const gone = await db.delete(sessions).where(eq(sessions.tokenHash, hashCookie(cookie)))
      .returning({ workspaceId: sessions.workspaceId, workspaceUserId: sessions.workspaceUserId });
    if (gone[0]) await auditSession(gone[0].workspaceId, gone[0].workspaceUserId, "auth.signed_out");
  }
}

// Best-effort cleanup hook callers can fire-and-forget.
export async function pruneExpiredSessions(): Promise<void> {
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
}

// Sign-in and sign-out go to the security log as the person they belong to.
export async function auditSession(workspaceId: string, workspaceUserId: string, action: "auth.signed_in" | "auth.signed_out", meta?: Record<string, unknown>) {
  const [u] = await db.select({ id: workspaceUsers.id, name: workspaceUsers.name, email: workspaceUsers.email })
    .from(workspaceUsers).where(eq(workspaceUsers.id, workspaceUserId)).limit(1);
  if (u) await auditAs(workspaceId, u, { action, ...(meta ? { meta } : {}) });
}
