import "server-only";
import { randomBytes } from "node:crypto";
import { and, eq, gt, inArray, isNull } from "drizzle-orm";
import { db, fixPasses, workspaceUsers } from "@crumb/db";

// The pass that lets one report ship without review (schema: fix_passes).
// Only lib/flow makes one, after every check passed, in the name of the admin
// who allowed shipping. One run uses it up.

const PASS_TTL_MS = 15 * 60_000;
const admins = (workspaceId: string) => db.select({ id: workspaceUsers.id }).from(workspaceUsers)
  .where(and(eq(workspaceUsers.workspaceId, workspaceId), eq(workspaceUsers.role, "admin"), isNull(workspaceUsers.deactivatedAt)));

export async function makePass(workspaceId: string, itemId: string, repo: string, adminId: string): Promise<void> {
  await db.insert(fixPasses).values({ workspaceId, itemId, repo, hash: randomBytes(32).toString("hex"), createdById: adminId, expiresAt: new Date(Date.now() + PASS_TTL_MS) });
}

/** True once per pass, for the repository it was made for, while its admin is one. */
export async function usePass(workspaceId: string, itemId: string, repo: string): Promise<boolean> {
  const [used] = await db.update(fixPasses).set({ usedAt: new Date() }).where(and(
    eq(fixPasses.workspaceId, workspaceId), eq(fixPasses.itemId, itemId), eq(fixPasses.repo, repo),
    isNull(fixPasses.usedAt), gt(fixPasses.expiresAt, new Date()), inArray(fixPasses.createdById, admins(workspaceId)),
  )).returning({ id: fixPasses.id });
  return !!used;
}
