import type { GithubRepoScope, Workspace } from "@crumb/db";

// Which repositories of a GitHub installation a workspace may use. Several
// workspaces can hold one installation, so every GitHub call takes a
// GithubAccess (never a bare installation id) and its token reaches only the
// workspace's own repositories; webhooks go through inScope. Client-safe.

export type ScopedRepo = { id: number; name: string };
export type GithubAccess = { installId: string; repoIds: number[] | null }; // null: all of them

// GitHub takes at most 500 repositories for one token.
export const MAX_PICKED = 500;

export function githubAccess(ws: Pick<Workspace, "githubAppInstallId" | "githubRepos">): GithubAccess | null {
  if (!ws.githubAppInstallId) return null;
  return { installId: ws.githubAppInstallId, repoIds: ws.githubRepos ? ws.githubRepos.picked.map(r => r.id) : null };
}

/** By id, which a rename keeps. An unknown id is in scope only without a limit. */
export const inScope = (scope: GithubRepoScope | null, repoId: number | null | undefined): boolean =>
  !scope || scope.picked.some(r => r.id === repoId);

/** For settings that hold a repository by name. */
export const nameInScope = (scope: GithubRepoScope | null, name: string): boolean =>
  !scope || scope.picked.some(r => r.name.toLowerCase() === name.toLowerCase());
