"use server";

import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db, workspaces, type GithubRepoScope, type Workspace } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { auditAs } from "@/lib/audit-server";
import { listInstallationRepos, userAuthorizeUrl, GITHUB_REDIRECT_URL } from "@/lib/integrations/github";
import { callbackUrlFromHeaders } from "@/lib/integrations/callback-url";
import { MAX_PICKED, nameInScope, type ScopedRepo } from "@/lib/integrations/github-scope";
import { log } from "@/lib/log";

type Fail = { ok: false; error: string };

// What this workspace may choose from: every repository of the installation,
// or, for one that joined a shared installation, those its admin proved they
// administer. Asked from GitHub each time, so names are current.
async function choices(ws: Workspace): Promise<ScopedRepo[]> {
  const all = await listInstallationRepos({ installId: ws.githubAppInstallId!, repoIds: null });
  const allowed = ws.githubRepos?.allowed;
  return all.filter(r => !allowed || allowed.some(a => a.id === r.id)).map(r => ({ id: r.id, name: r.fullName }));
}

export async function listGithubRepos(): Promise<{ ok: true; repos: ScopedRepo[] } | Fail> {
  const { workspace, user } = await getActiveSession();
  if (user.role !== "admin") return { ok: false, error: "forbidden" };
  if (!workspace.githubAppInstallId) return { ok: false, error: "github_not_connected" };
  try {
    return { ok: true, repos: await choices(workspace) };
  } catch (err) {
    log.error("github repository list failed", { scope: "crumb/github", err });
    return { ok: false, error: "provider_list_failed" };
  }
}

/** The repositories this workspace uses. Null: all of them, for the workspace that isn't limited. */
export async function saveGithubRepos(ids: number[] | null): Promise<{ ok: true } | Fail> {
  const { workspace, user } = await getActiveSession();
  if (user.role !== "admin") return { ok: false, error: "forbidden" };
  if (!workspace.githubAppInstallId) return { ok: false, error: "github_not_connected" };
  const allowed = workspace.githubRepos?.allowed;
  let scope: GithubRepoScope | null = null;
  if (ids === null) {
    if (allowed) return { ok: false, error: "forbidden" };
  } else {
    if (!Array.isArray(ids) || ids.length > MAX_PICKED) return { ok: false, error: "too_many_repos" };
    let from: ScopedRepo[];
    try {
      from = await choices(workspace);
    } catch (err) {
      log.error("github repository list failed", { scope: "crumb/github", err });
      return { ok: false, error: "provider_list_failed" };
    }
    scope = { picked: from.filter(r => ids.includes(r.id)), ...(allowed ? { allowed } : {}) };
  }
  // Settings that name a repository outside the picks go with it.
  const current = workspace.githubDefaultRepo;
  const defaultRepo = current && nameInScope(scope, current) ? current : scope?.picked.length === 1 ? scope.picked[0]!.name : null;
  const ingest = workspace.githubIngest;
  await db.update(workspaces).set({
    githubRepos: scope,
    githubDefaultRepo: defaultRepo,
    ...(ingest?.repos ? { githubIngest: { ...ingest, repos: ingest.repos.filter(r => nameInScope(scope, r)) } } : {}),
  }).where(eq(workspaces.id, workspace.id));
  await auditAs(workspace.id, user, { action: "github.repos_updated", meta: { repos: scope ? scope.picked.map(r => r.name).join(", ") || "none" : "all" } });
  revalidatePath("/settings", "layout");
  return { ok: true };
}

/** Asks GitHub again what the admin administers, for a repository made since. */
export async function refreshGithubRepos(): Promise<Fail> {
  const { workspace, user } = await getActiveSession();
  if (user.role !== "admin") return { ok: false, error: "forbidden" };
  if (!workspace.githubAppInstallId) return { ok: false, error: "github_not_connected" };
  const url = userAuthorizeUrl(workspace.id, workspace.githubAppInstallId, callbackUrlFromHeaders("github", GITHUB_REDIRECT_URL()));
  if (!url) return { ok: false, error: "github_not_configured" };
  redirect(url);
}
