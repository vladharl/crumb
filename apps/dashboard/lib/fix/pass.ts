import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, inArray, isNull } from "drizzle-orm";
import { db, fixPasses, workspaceUsers, type Workspace } from "@crumb/db";

// The pass that lets one report by the test customer ship without review
// (schema: fix_passes). An admin's click makes it, it travels in that click's
// widget token, the first request takes it, and one run uses it up.

export const PASS_TTL_SEC = 15 * 60;
const hash = (pass: string) => createHash("sha256").update(pass).digest("hex");
const admins = (workspaceId: string) => db.select({ id: workspaceUsers.id }).from(workspaceUsers)
  .where(and(eq(workspaceUsers.workspaceId, workspaceId), eq(workspaceUsers.role, "admin"), isNull(workspaceUsers.deactivatedAt)));

export async function makePass(workspaceId: string, repo: string, adminId: string): Promise<string> {
  const pass = randomBytes(24).toString("base64url");
  await db.insert(fixPasses).values({ workspaceId, repo, hash: hash(pass), createdById: adminId, expiresAt: new Date(Date.now() + PASS_TTL_SEC * 1000) });
  return pass;
}

const live = (workspaceId: string) => and(eq(fixPasses.workspaceId, workspaceId), isNull(fixPasses.usedAt), gt(fixPasses.expiresAt, new Date()), inArray(fixPasses.createdById, admins(workspaceId)));

/** A new request takes the pass it came with. `email`: a pass works only for the teammate it was made for. */
export async function takePass(ws: Pick<Workspace, "id" | "slug">, itemId: string, pass: string, email: string): Promise<void> {
  const by = email.match(/^preview\+([0-9a-f-]{36})@/i)?.[1];
  if (!by || email !== `preview+${by}@${ws.slug}.invalid`) return;
  await db.update(fixPasses).set({ itemId })
    .where(and(live(ws.id), eq(fixPasses.hash, hash(pass)), eq(fixPasses.createdById, by), isNull(fixPasses.itemId)));
}

/** True once per pass, for the repository it was made for. */
export async function usePass(workspaceId: string, itemId: string, repo: string): Promise<boolean> {
  const [used] = await db.update(fixPasses).set({ usedAt: new Date() })
    .where(and(live(workspaceId), eq(fixPasses.itemId, itemId), eq(fixPasses.repo, repo))).returning({ id: fixPasses.id });
  return !!used;
}
