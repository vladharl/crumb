import "server-only";
import { gunzip } from "node:zlib";
import { promisify } from "node:util";
import { githubApi } from "@/lib/integrations/github";
import type { GithubAccess } from "@/lib/integrations/github-scope";
import type { RepoFile } from "./find";
import { READY_LABEL, SHIPPED_LABEL } from "./issue";
import { sourcePath, testPath } from "./rules";
import { canShip, checkWorkflow, type WorkflowState } from "./workflow";

// The source files of a repository's default branch, read in one download
// (GitHub's tarball) and kept in memory for this run only.

const MAX_ZIPPED = 60 * 1024 * 1024;
const MAX_UNZIPPED = 400 * 1024 * 1024;
const MAX_FILE = 200_000;

export const FIX_WORKFLOW_PATH = ".github/workflows/crumb-fix.yml";

export type RepoProblem = "no_fix_workflow" | "fix_workflow_changed" | "fix_workflow_secrets" | "fix_workflow_unpinned" | "unprotected_main" | "ship_not_filled_in";
// What Crumb can see of the setup. `approvals`: what the default branch asks
// for; null without a pull request rule. `canShip`: the team filled in its
// parts of the workflow for it.
export type RepoState = { workflow: "missing" | WorkflowState; approvals: number | null; checked: boolean; isPublic: boolean; canShip: boolean };
// `actions` and `shipped`: the workflow did it here before, so GitHub allows
// it. False only means nobody knows: this app may not read those settings.
export type RepoSetup = { workflow: "missing" | WorkflowState; approvals: number | null; checked: boolean; actions: boolean; shipped: boolean };
type Rule = { type?: string; parameters?: { required_approving_review_count?: number; required_status_checks?: unknown[] } };

/**
 * May a fix start here? The workflow must still be ours (./workflow), and
 * nothing may reach the default branch past a pull request with a status check
 * and an approval. A run that ships by a pass needs no approval; `ship` in the
 * answer says if it may ship here.
 *
 * Only rulesets count: this app may not read who has to approve under GitHub's
 * older branch protection, and a guess is no guardrail. Throws when GitHub
 * doesn't answer.
 */
export async function checkRepo(access: GithubAccess, repo: string, ship: boolean): Promise<{ ok: true; isPublic: boolean; ship: boolean } | { ok: false; error: RepoProblem }> {
  const s = await readRepo(access, repo);
  if (s.workflow === "missing") return { ok: false, error: "no_fix_workflow" };
  if (s.workflow !== "ok") return { ok: false, error: `fix_workflow_${s.workflow}` };
  if (!isProtected(s, ship)) return { ok: false, error: "unprotected_main" };
  // A branch that asks for an approval gets a pull request to approve.
  const mayShip = ship && s.approvals === 0;
  if (mayShip && !s.canShip) return { ok: false, error: "ship_not_filled_in" };
  return { ok: true, isPublic: s.isPublic, ship: mayShip };
}

const isProtected = (s: RepoState, ship: boolean) => s.checked && s.approvals !== null && (ship || s.approvals >= 1);

/** The setup on Auto-fix. Throws when GitHub doesn't answer. */
export async function repoSetup(access: GithubAccess, repo: string): Promise<RepoSetup> {
  const [{ workflow, approvals, checked }, actions, shipped] = await Promise.all([readRepo(access, repo), labeled(access, repo, READY_LABEL), labeled(access, repo, SHIPPED_LABEL)]);
  return { workflow, approvals, checked, actions, shipped };
}

// The workflow labels Crumb's issue once it opened the pull request, and again
// once that shipped. The issue is what this app may read: it has no access to
// pull requests or to the settings themselves.
async function labeled(access: GithubAccess, repo: string, label: string): Promise<boolean> {
  try {
    const r = await githubApi(access, `/repos/${repo}/issues?labels=${label}&state=all&per_page=1`);
    const list = r.ok ? ((await r.json()) as unknown) : [];
    return Array.isArray(list) && list.length > 0;
  } catch { return false; }
}

async function readRepo(access: GithubAccess, repo: string): Promise<RepoState> {
  const get = async (path: string) => {
    const r = await githubApi(access, `/repos/${repo}${path}`);
    if (!r.ok && r.status !== 404) throw new Error(`github_repo_check_failed: ${r.status}`);
    return r.ok ? ((await r.json()) as unknown) : null;
  };
  const [file, about] = await Promise.all([get(`/contents/${FIX_WORKFLOW_PATH}`), get("")]) as [{ content?: string } | null, { default_branch?: string; private?: boolean } | null];
  if (!about?.default_branch) throw new Error("github_repo_check_failed: no default branch");
  const rules = (await get(`/rules/branches/${encodeURIComponent(about.default_branch)}?per_page=100`)) as Rule[] | null;
  const of = (type: string) => (Array.isArray(rules) ? rules : []).filter((r) => r.type === type).map((r) => r.parameters ?? {});
  const pulls = of("pull_request").map((p) => p.required_approving_review_count ?? 0);
  const text = file ? Buffer.from(file.content ?? "", "base64").toString("utf8") : null;
  return {
    workflow: text === null ? "missing" : checkWorkflow(text),
    canShip: text !== null && canShip(text),
    approvals: pulls.length ? Math.max(...pulls) : null,
    checked: of("required_status_checks").some((p) => !!p.required_status_checks?.length),
    // Unsure counts as public.
    isPublic: about.private !== true,
  };
}

// More than this and only the folders are listed.
const MAX_LISTED = 10_000;
export type RepoTree = { files: string[]; folders: string[]; gone: string[]; partial: boolean };

/**
 * What a fix could touch, for "Files it never changes": source and test files.
 * `gone`: paths in `saved` that aren't in the repository now. Throws when
 * GitHub doesn't answer.
 */
export async function listRepo(access: GithubAccess, repo: string, saved: readonly string[]): Promise<RepoTree> {
  const r = await githubApi(access, `/repos/${repo}/git/trees/HEAD?recursive=1`);
  if (!r.ok) throw new Error(`github_tree_failed: ${r.status}`);
  const { tree = [], truncated = false } = (await r.json()) as { tree?: Array<{ path: string; type: string }>; truncated?: boolean };
  const all = new Set(tree.map((t) => t.path.toLowerCase()));
  const files = tree.filter((t) => t.type === "blob" && (sourcePath(t.path) || testPath(t.path))).map((t) => t.path);
  const partial = truncated || files.length > MAX_LISTED;
  return {
    files: files.length > MAX_LISTED ? [] : files,
    folders: files.length > MAX_LISTED ? [...new Set(files.filter((f) => f.includes("/")).map((f) => f.slice(0, f.lastIndexOf("/"))))].slice(0, MAX_LISTED) : [],
    // A cut list can't tell what is missing.
    gone: truncated ? [] : saved.filter((p) => !all.has(p.toLowerCase())),
    partial,
  };
}

export async function loadRepo(access: GithubAccess, repo: string): Promise<RepoFile[]> {
  const r = await githubApi(access, `/repos/${repo}/tarball`);
  if (!r.ok || !r.body) throw new Error(`github_tarball_failed: ${r.status}`);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) {
    size += c.length;
    if (size > MAX_ZIPPED) throw new Error("repo_too_big");
    chunks.push(Buffer.from(c));
  }
  return untar(await promisify(gunzip)(Buffer.concat(chunks), { maxOutputLength: MAX_UNZIPPED }));
}

const str = (b: Buffer) => { const end = b.indexOf(0); return b.toString("utf8", 0, end < 0 ? b.length : end); };

// Regular source and test files of a tar, without the top folder GitHub adds. Long
// paths come in a pax header ("path=…") before the file.
export function untar(tar: Buffer): RepoFile[] {
  const out: RepoFile[] = [];
  let long: string | null = null;
  for (let at = 0; at + 512 <= tar.length;) {
    const h = tar.subarray(at, at + 512);
    if (h[0] === 0) break;
    const size = parseInt(str(h.subarray(124, 136)).trim() || "0", 8);
    if (!Number.isFinite(size) || size < 0) break;
    const type = String.fromCharCode(h[156]!);
    const body = tar.subarray(at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
    if (type === "x") {
      long = body.toString("utf8").match(/^\d+ path=(.*)$/m)?.[1] ?? null;
      continue;
    }
    const prefix = str(h.subarray(345, 500));
    const full = long ?? (prefix ? `${prefix}/${str(h.subarray(0, 100))}` : str(h.subarray(0, 100)));
    if (type !== "g") long = null;
    if (type !== "0" && type !== "\0") continue;
    const path = full.slice(full.indexOf("/") + 1);
    if (size > MAX_FILE || !(sourcePath(path) || testPath(path)) || body.includes(0)) continue;
    out.push({ path, text: body.toString("utf8") });
  }
  return out;
}
