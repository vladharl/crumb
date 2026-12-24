import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, workspaces, workspaceUsers } from "@crumb/db";
import { hasAccess } from "./permissions-db";
import { auditSession, createSession } from "./auth";

// The AI app directories (Claude, ChatGPT) need a test account their reviewers
// can open with an email and a password, with no emailed link. One account on
// one sample workspace gets that, and only while this is set:
//
//   CRUMB_REVIEW_LOGIN=<workspace-slug>:<email>:<sha256 of the password, hex>
//
// The workspace must be a `seed-demo` one and the person must not be an admin,
// so a wrong slug can't open a real team's data.
const SAMPLE_NAME = "Googol";

function configured(): { slug: string; email: string; hash: string } | null {
  const m = /^([a-z0-9-]+):([^\s:@]+@[^\s:@]+):([0-9a-f]{64})$/i.exec(process.env.CRUMB_REVIEW_LOGIN?.trim() ?? "");
  return m ? { slug: m[1]!, email: m[2]!.toLowerCase(), hash: m[3]!.toLowerCase() } : null;
}

export const isReviewEmail = (email: string): boolean => configured()?.email === email.trim().toLowerCase();

/** A session for the review account, or null when anything doesn't match. */
export async function reviewSignIn(email: string, password: string): Promise<{ cookieValue: string; expiresAt: Date } | null> {
  const c = configured();
  if (!c || !isReviewEmail(email)) return null;
  const got = createHash("sha256").update(password).digest();
  if (!timingSafeEqual(got, Buffer.from(c.hash, "hex"))) return null;

  const [u] = await db.select({ id: workspaceUsers.id, workspaceId: workspaceUsers.workspaceId, role: workspaceUsers.role, isOwner: workspaceUsers.isOwner })
    .from(workspaceUsers).innerJoin(workspaces, eq(workspaces.id, workspaceUsers.workspaceId))
    .where(and(
      eq(workspaces.slug, c.slug), eq(workspaces.name, SAMPLE_NAME),
      eq(workspaceUsers.email, c.email), hasAccess(),
    )).limit(1);
  if (!u || u.isOwner || u.role === "admin") return null;

  const s = await createSession(u.workspaceId, u.id);
  await auditSession(u.workspaceId, u.id, "auth.signed_in", { method: "review_password" });
  return s;
}
