import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db, workspaces, workspaceUsers } from "@crumb/db";
import { createSession, SESSION_COOKIE } from "@/lib/auth";
import { demoSlug } from "@/lib/demo";
import { callerIpFromRequest, checkRateLimitAsync, tooManyRequests } from "@/lib/rate-limit";
import { originFromHeaders } from "@/lib/origin";

export const dynamic = "force-dynamic";

// One click into the demo workspace as its read-only viewer. Replaces any
// session this browser had.
// ponytail: a session row per visit, pruned at expiry like any other.
export async function GET(req: Request) {
  // Each visit adds a session row.
  const rl = await checkRateLimitAsync(`demo:${callerIpFromRequest(req)}`, { capacity: 60, refillPerSec: 0.2 });
  if (!rl.ok) return tooManyRequests(rl.retryAfterSeconds);
  const slug = demoSlug();
  if (!slug) return new NextResponse("Not found", { status: 404 });
  const [row] = await db
    .select({ workspaceId: workspaces.id, userId: workspaceUsers.id })
    .from(workspaceUsers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceUsers.workspaceId))
    .where(and(eq(workspaces.slug, slug), eq(workspaceUsers.role, "viewer")))
    .limit(1);
  if (!row) return new NextResponse("Not found", { status: 404 });
  const s = await createSession(row.workspaceId, row.userId);
  const res = NextResponse.redirect(new URL("/home", originFromHeaders(req.headers) ?? req.url), 303);
  res.cookies.set(SESSION_COOKIE, s.cookieValue, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    expires: s.expiresAt,
    path: "/",
  });
  return res;
}
