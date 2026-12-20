import type { GithubIngestConfig } from "@crumb/db";

// GitHub community ingest settings (workspaces.github_ingest) with their
// defaults. Client-safe.

export type GithubIngest = {
  repos: string[];
  issues: boolean;
  discussions: boolean;
  label: string | null;
  writeBack: boolean;
  cursors: Record<string, string>;
};

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

// Ingest is off until an admin picks repos. Issues and discussions are both
// read once it's on. Writing back is off: it posts on the team's public repos.
export function readGithubIngest(c: GithubIngestConfig | null | undefined): GithubIngest {
  return {
    repos: (c?.repos ?? []).filter(r => typeof r === "string" && REPO_RE.test(r)).slice(0, 50),
    issues: c?.issues ?? true,
    discussions: c?.discussions ?? true,
    label: typeof c?.label === "string" && c.label.trim() ? c.label.trim().slice(0, 50) : null,
    writeBack: c?.writeBack ?? false,
    cursors: c?.cursors ?? {},
  };
}

// The label Crumb puts on a linked issue for each request status. Statuses
// without one leave the labels alone.
export const STATUS_LABEL: Record<string, string> = {
  planned: "status: planned",
  progress: "status: in progress",
  shipped: "status: shipped",
  declined: "status: won't do",
};

// The comment posted with the label.
export function statusComment(workspaceName: string, status: string): string | null {
  switch (status) {
    case "planned": return `${workspaceName} has planned this. We'll update this issue when work starts.`;
    case "progress": return `${workspaceName} is working on this now.`;
    case "shipped": return `${workspaceName} shipped this. Thanks for asking for it.`;
    case "declined": return `${workspaceName} decided not to build this for now. Thanks for raising it.`;
    default: return null;
  }
}

// People who post as the repository's own team. Their issues are work items,
// not community feedback, so ingest skips them.
export const TEAM_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
