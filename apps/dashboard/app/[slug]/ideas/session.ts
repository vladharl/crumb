import "server-only";
import { cookies } from "next/headers";
import { publicBase } from "@/lib/public-base";
import { PORTAL_COOKIE, SESSION_DAYS, portalUser, readSessionValue, sessionValue, type PortalUser, type PortalWs } from "@/lib/portal/server";

// One cookie per workspace, so signing in to one vendor's portal says nothing
// to another's on the same host.
export const cookieName = (slug: string) => `${PORTAL_COOKIE}_${slug.replace(/-/g, "_")}`;

export async function viewer(ws: PortalWs): Promise<PortalUser | null> {
  const id = readSessionValue(ws, cookies().get(cookieName(ws.slug))?.value);
  return portalUser(ws, id);
}

export function setSession(ws: PortalWs, accountUserId: string) {
  cookies().set(cookieName(ws.slug), sessionValue(ws, accountUserId), {
    httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax",
    path: publicBase(ws.slug) || "/", maxAge: SESSION_DAYS * 86400,
  });
}

export function clearSession(ws: PortalWs) {
  cookies().delete({ name: cookieName(ws.slug), path: publicBase(ws.slug) || "/" });
}
