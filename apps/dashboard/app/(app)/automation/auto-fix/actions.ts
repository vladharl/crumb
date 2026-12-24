"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db, workspaces } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { fixAvailable, fixProblem } from "@/lib/fix/run";
import { readFixAuto, readFixMode, readTestUrl } from "@/lib/fix/auto";
import { auditAs } from "@/lib/audit-server";

// What the test customer's reports start, for the default repository only
// (lib/fix/auto.ts). Runs go out in the name of the admin who saved it.
export async function saveFixAuto(input: { mode: string; testUrl: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  const { workspace, user } = await getActiveSession();
  if (user.role !== "admin") return { ok: false, error: "forbidden" };
  const repo = workspace.githubDefaultRepo;
  if (!repo || !fixAvailable(workspace)) return { ok: false, error: "no_fix_repo" };
  const testUrl = readTestUrl(input.testUrl);
  if (typeof input.testUrl === "string" && input.testUrl.trim() && !testUrl) return { ok: false, error: "bad_test_url" };
  const auto = readFixMode(input.mode);
  const before = readFixAuto(workspace.fix, repo);
  // Turning it up asks GitHub first, so the answer is here and not in a failed run.
  if (auto !== "off" && auto !== before.mode) {
    const problem = await fixProblem(workspace, auto === "ship");
    if (problem) return { ok: false, error: problem };
  }
  // What real customers' reports may start stays (saveFlow in ../actions).
  const kept = workspace.fix?.repo?.toLowerCase() === repo.toLowerCase() ? workspace.fix : {};
  await db.update(workspaces).set({ fix: { ...kept, repo, auto, testUrl, by: user.id } }).where(eq(workspaces.id, workspace.id));
  if (before.mode !== auto) await auditAs(workspace.id, user, { action: "fix.updated", meta: { repo, from: before.mode, to: auto } });
  revalidatePath("/automation", "layout");
  return { ok: true };
}
