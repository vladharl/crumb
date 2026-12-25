import { NextResponse } from "next/server";
import { and, eq, ne, sql } from "drizzle-orm";
import { db, workspaces, type GithubRepoScope } from "@crumb/db";
import {
  fetchInstallationMeta, mintInstallationToken, userAuthorizeUrl, verifyInstallOwnership, GITHUB_REDIRECT_URL,
} from "@/lib/integrations/github";
import { redirectToSettings, verifyCallback } from "@/lib/integrations/callback";
import { callbackUrlFromRequest } from "@/lib/integrations/callback-url";
import { withoutAlert } from "@/lib/integrations/revoke";
import { log } from "@/lib/log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GitHub App callback. Triggered after the admin completes the install on
// GitHub. installation_id arrives as a plain query parameter, so before it is
// persisted (with the account login) the person finishing the install must own
// it (verifyInstallOwnership). Several workspaces can hold one installation.
// The first reaches every repository; one that joins later reaches only the
// repositories an admin picks (github-scope.ts), out of those the person
// administers on GitHub.

function redirectBack(req: Request, slug: string, err?: unknown): Response {
  return redirectToSettings(req, "github", slug, err);
}

export async function GET(req: Request) {
  const url = new URL(req.url);

  // Surfaces an error if the admin canceled on GitHub's side.
  const setupAction = url.searchParams.get("setup_action");
  if (setupAction && setupAction !== "install" && setupAction !== "update") {
    return redirectBack(req, `error_${encodeURIComponent(setupAction)}`);
  }

  const state = url.searchParams.get("state");
  if (!state) return redirectBack(req, "error_missing_params");

  const v = await verifyCallback(req, "github", state);
  if (!v.ok) return v.redirect;

  // Back from GitHub's user authorization (below), which returns only code +
  // state, the installation id is the one signed into the state.
  const installationId = v.data ?? url.searchParams.get("installation_id");
  // Canonical digits only (no leading zeros): the id is interpolated into
  // App-JWT API paths and string-compared with the stored install id below.
  if (!installationId || !/^[1-9]\d*$/.test(installationId)) return redirectBack(req, "error_missing_params");
  const code = url.searchParams.get("code");

  const [ws] = await db
    .select({ id: workspaces.id, install: workspaces.githubAppInstallId, repos: workspaces.githubRepos, defaultRepo: workspaces.githubDefaultRepo })
    .from(workspaces)
    .where(eq(workspaces.id, v.workspaceId))
    .limit(1);
  if (!ws) return redirectBack(req, "error_workspace_gone");

  const holds = ws.install === installationId;
  // The first workspace stays unlimited when it reconnects. One that finds
  // another workspace here, or joined that way before, needs proof.
  const limited = holds ? !!ws.repos?.allowed : await heldByOther(db, installationId, ws.id);

  // With the App's OAuth credentials set, ownership needs a code. GitHub adds
  // one only to a fresh install with user authorization on; reconnecting an
  // App that is already installed (setup_action=update, or none) comes back
  // without one. So send the installer through GitHub's user authorization,
  // once: on the way back the state carries the id, and no code fails closed.
  if (!code && !v.data) {
    const authorize = userAuthorizeUrl(ws.id, installationId, callbackUrlFromRequest("github", GITHUB_REDIRECT_URL(), req));
    if (authorize) return NextResponse.redirect(authorize);
  }

  let meta;
  try {
    meta = await fetchInstallationMeta(installationId);
  } catch (err) {
    log.error("github fetchInstallationMeta failed", { scope: "crumb/github", err });
    return redirectBack(req, "error_meta_failed", err);
  }

  const owned = await verifyInstallOwnership(installationId, meta, { code, setupAction }, limited);
  if (!owned) return redirectBack(req, "error_not_owner");
  if (limited) {
    // Install recency (self-host without OAuth) says nothing about repositories.
    if (!owned.adminRepos) return redirectBack(req, "error_install_taken");
    if (owned.adminRepos.length === 0) return redirectBack(req, "error_no_admin_repos");
    // A second admin of the same workspace adds to what the first one proved.
    const proven = owned.adminRepos;
    const before = holds ? ws.repos!.allowed!.filter(r => !proven.some(p => p.id === r.id)) : [];
    const allowed = [...proven, ...before];
    const kept = holds ? allowed.filter(r => ws.repos!.picked.some(p => p.id === r.id)) : [];
    const picked = kept.length === 0 && allowed.length === 1 ? allowed : kept;
    const names = picked.map(r => r.name);
    await bind(installationId, ws.id, meta.account.login, {
      repos: { picked, allowed, by: { ...(holds ? ws.repos!.by : {}), ...(owned.githubUserId ? { [v.userId]: owned.githubUserId } : {}) } },
      defaultRepo: names.find(n => holds && n === ws.defaultRepo) ?? (names.length === 1 ? names[0] : null),
    });
    return redirectBack(req, picked.length ? "connected" : "connected_pick");
  }

  // Convenience: if the install grants access to exactly one repo, pre-select
  // it as the default so the admin can create issues immediately. Best-effort.
  // A page of two answers that in one request; listInstallationRepos would
  // page through every repository a large install reaches.
  // ponytail: ghFetch's headers repeated here; use listInstallationRepos once
  // it takes a page limit.
  let defaultRepo: string | null = null;
  try {
    const resp = await fetch("https://api.github.com/installation/repositories?per_page=2", {
      headers: {
        authorization: `Bearer ${await mintInstallationToken({ installId: installationId, repoIds: null })}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
      },
    });
    if (!resp.ok) throw new Error(`github_list_repos_failed: ${resp.status}`);
    const { repositories } = (await resp.json()) as { repositories: Array<{ full_name: string }> };
    if (repositories.length === 1) defaultRepo = repositories[0].full_name;
  } catch (err) {
    log.warn("github repo pre-select failed (non-fatal)", { scope: "crumb/github", err });
  }

  // Another workspace connected it in the meantime: start over, as a joiner.
  if (!(await bind(installationId, ws.id, meta.account.login, {
    repos: holds ? ws.repos : null,
    defaultRepo: (holds && ws.defaultRepo) || (holds && ws.repos ? null : defaultRepo),
  }, !holds))) {
    return redirectBack(req, "error_install_taken");
  }
  return redirectBack(req, "connected");
}

type Tx = Pick<typeof db, "select">;

async function heldByOther(tx: Tx, installationId: string, workspaceId: string): Promise<boolean> {
  const [other] = await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(and(eq(workspaces.githubAppInstallId, installationId), ne(workspaces.id, workspaceId)))
    .limit(1);
  return !!other;
}

// One bind per installation at a time, so two workspaces can't both come in
// as the first. False: `onlyIfFree` and it wasn't.
async function bind(
  installationId: string,
  workspaceId: string,
  account: string,
  v: { repos: GithubRepoScope | null; defaultRepo: string | null },
  onlyIfFree = false,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`github-install:${installationId}`}))`);
    if (onlyIfFree && await heldByOther(tx, installationId, workspaceId)) return false;
    await tx
      .update(workspaces)
      .set({
        githubAppInstallId:      installationId,
        githubAppInstallAccount: account,
        githubDefaultRepo:       v.defaultRepo,
        githubRepos:             v.repos,
        githubInstalledAt:       new Date(),
        integrationAlerts:       withoutAlert("github"),
      })
      .where(eq(workspaces.id, workspaceId));
    return true;
  });
}
