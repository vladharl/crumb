import "server-only";
import { gunzip } from "node:zlib";
import { promisify } from "node:util";
import { githubApi } from "@/lib/integrations/github";
import type { RepoFile } from "./find";
import { sourcePath } from "./rules";

// The source files of a repository's default branch, read in one download
// (GitHub's tarball) and kept in memory for this run only.

const MAX_ZIPPED = 60 * 1024 * 1024;
const MAX_UNZIPPED = 400 * 1024 * 1024;
const MAX_FILE = 200_000;

export const FIX_WORKFLOW_PATH = ".github/workflows/crumb-fix.yml";

export async function hasFixWorkflow(installationId: string, repo: string): Promise<boolean> {
  const r = await githubApi(installationId, `/repos/${repo}/contents/${FIX_WORKFLOW_PATH}`);
  if (r.status === 404) return false;
  if (!r.ok) throw new Error(`github_contents_failed: ${r.status}`);
  return true;
}

export async function loadRepo(installationId: string, repo: string): Promise<RepoFile[]> {
  const r = await githubApi(installationId, `/repos/${repo}/tarball`);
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

// Regular source files of a tar, without the top folder GitHub adds. Long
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
    if (size > MAX_FILE || !sourcePath(path) || body.includes(0)) continue;
    out.push({ path, text: body.toString("utf8") });
  }
  return out;
}
