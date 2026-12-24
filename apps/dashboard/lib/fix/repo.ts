import "server-only";
import { gunzip } from "node:zlib";
import { promisify } from "node:util";
import { githubApi } from "@/lib/integrations/github";
import type { GithubAccess } from "@/lib/integrations/github-scope";
import type { RepoFile } from "./find";
import { sourcePath, testPath } from "./rules";
import { checkWorkflow } from "./workflow";

// The source files of a repository's default branch, read in one download
// (GitHub's tarball) and kept in memory for this run only.

const MAX_ZIPPED = 60 * 1024 * 1024;
const MAX_UNZIPPED = 400 * 1024 * 1024;
const MAX_FILE = 200_000;

export const FIX_WORKFLOW_PATH = ".github/workflows/crumb-fix.yml";

export type RepoProblem = "no_fix_workflow" | "fix_workflow_changed" | "fix_workflow_secrets" | "fix_workflow_unpinned" | "unprotected_main";
type Rule = { type?: string; parameters?: { required_approving_review_count?: number; required_status_checks?: unknown[] } };

/**
 * May a fix start here? The workflow must still be ours (./workflow), and
 * nothing may reach the default branch past a pull request with a status check
 * and an approval. A run that ships by an admin's pass needs no approval.
 *
 * Only rulesets count: this app may not read who has to approve under GitHub's
 * older branch protection, and a guess is no guardrail. Throws when GitHub
 * doesn't answer.
 */
export async function checkRepo(access: GithubAccess, repo: string, ship: boolean): Promise<{ ok: true; isPublic: boolean } | { ok: false; error: RepoProblem }> {
  const get = async (path: string) => {
    const r = await githubApi(access, `/repos/${repo}${path}`);
    if (!r.ok && r.status !== 404) throw new Error(`github_repo_check_failed: ${r.status}`);
    return r.ok ? ((await r.json()) as unknown) : null;
  };
  const [file, about] = await Promise.all([get(`/contents/${FIX_WORKFLOW_PATH}`), get("")]) as [{ content?: string } | null, { default_branch?: string; private?: boolean } | null];
  if (!about?.default_branch) throw new Error("github_repo_check_failed: no default branch");
  if (!file) return { ok: false, error: "no_fix_workflow" };
  const state = checkWorkflow(Buffer.from(file.content ?? "", "base64").toString("utf8"));
  if (state !== "ok") return { ok: false, error: `fix_workflow_${state}` };

  const rules = (await get(`/rules/branches/${encodeURIComponent(about.default_branch)}?per_page=100`)) as Rule[] | null;
  const has = (type: string, ok: (p: NonNullable<Rule["parameters"]>) => boolean) => Array.isArray(rules) && rules.some((r) => r.type === type && ok(r.parameters ?? {}));
  if (!has("pull_request", (p) => ship || (p.required_approving_review_count ?? 0) >= 1) || !has("required_status_checks", (p) => !!p.required_status_checks?.length)) {
    return { ok: false, error: "unprotected_main" };
  }
  // Unsure counts as public.
  return { ok: true, isPublic: about.private !== true };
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
