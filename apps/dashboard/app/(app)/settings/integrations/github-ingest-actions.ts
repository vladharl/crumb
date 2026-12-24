"use server";

import { may } from "@/lib/permissions";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db, workspaces } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { listInstallationRepos } from "@/lib/integrations/github";
import { githubAccess, nameInScope } from "@/lib/integrations/github-scope";
import { readGithubIngest } from "@/lib/integrations/github-ingest-config";

export type Result = { ok: true } | { ok: false; error: string };

export async function listIngestRepos(): Promise<{ ok: true; repos: string[] } | { ok: false; error: string }> {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "connections.manage")) return { ok: false, error: "Your role can't change this." };
  const access = githubAccess(workspace);
  if (!access) return { ok: false, error: "Connect GitHub first." };
  try {
    return { ok: true, repos: (await listInstallationRepos(access)).map(r => r.fullName) };
  } catch {
    return { ok: false, error: "Couldn't load repositories from GitHub. Try again in a few minutes." };
  }
}

export async function saveGithubIngest(input: { repos: string[]; read: "both" | "issues" | "discussions"; label: string; writeBack: boolean }): Promise<Result> {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "connections.manage") || isDemo(workspace)) return { ok: false, error: "Your role can't change this." };
  const before = readGithubIngest(workspace.githubIngest);
  const next = readGithubIngest({
    repos: input.repos.filter(r => nameInScope(workspace.githubRepos, r)),
    issues: input.read !== "discussions",
    discussions: input.read !== "issues",
    label: input.label,
    writeBack: input.writeBack === true,
    // A repo added now starts from now, so its back catalogue isn't pulled in.
    cursors: Object.fromEntries(input.repos.map(r => [r, before.cursors[r] ?? new Date().toISOString()])),
  });
  await db.update(workspaces).set({ githubIngest: next }).where(eq(workspaces.id, workspace.id));
  revalidatePath("/settings", "layout");
  return { ok: true };
}
