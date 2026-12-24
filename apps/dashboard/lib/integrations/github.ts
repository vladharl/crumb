import "server-only";
import { createSign, createHmac, timingSafeEqual } from "node:crypto";
import { signState } from "./state";
import { log } from "@/lib/log";
import { isCloud } from "@/lib/tier";
import type { GithubAccess, ScopedRepo } from "./github-scope";

// GitHub App (not OAuth App). Docs:
//   https://docs.github.com/en/apps/creating-github-apps
//   https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation
//
// Install flow:
//   1. Admin clicks Connect → we redirect to /apps/{slug}/installations/new?state=<signed>.
//   2. Admin picks org + repos on GitHub.
//   3. GitHub redirects to /api/integrations/github/callback?installation_id=N&setup_action=install&state=...
//      (plus &code=... when the App requests user authorization during install).
//      With the App's OAuth credentials set, a callback without a code (the
//      App was already installed: setup_action=update, or none) first goes
//      through GitHub's user authorization (userAuthorizeUrl), which comes
//      back to the callback with a code.
//   4. We check the installation belongs to whoever finished the install
//      (verifyInstallOwnership), then persist installation_id + account login.
//      Per-request, we mint a fresh installation token by signing an App JWT
//      and trading it.
//
// Installation tokens expire in 1h; we cache them per installation_id in
// module memory for 50 minutes. Multi-instance Next deploys each mint
// their own; GitHub allows it.

export function githubConfigured(): boolean {
  return !!process.env.GITHUB_APP_ID?.trim()
    && !!process.env.GITHUB_APP_PRIVATE_KEY?.trim()
    && !!process.env.GITHUB_APP_SLUG?.trim()
    // Cloud binds an install only after the installer's OAuth proves they own
    // it, so without the client credentials a Connect could never finish.
    && (!isCloud() || (!!process.env.GITHUB_APP_CLIENT_ID?.trim() && !!process.env.GITHUB_APP_CLIENT_SECRET?.trim()));
}

export const GITHUB_APP_ID = () => process.env.GITHUB_APP_ID?.trim() ?? null;
export const GITHUB_APP_SLUG = () => process.env.GITHUB_APP_SLUG?.trim() ?? null;
export const GITHUB_WEBHOOK_SECRET = () => process.env.GITHUB_WEBHOOK_SECRET?.trim() ?? null;
export const GITHUB_REDIRECT_URL = () => process.env.GITHUB_REDIRECT_URL?.trim() ?? null;

// PEM key handling. Env vars typically have \n encoded as literal "\n";
// normalize to real newlines before passing to createSign.
function appPrivateKey(): string {
  const raw = process.env.GITHUB_APP_PRIVATE_KEY?.trim();
  if (!raw) throw new Error("GITHUB_APP_PRIVATE_KEY is not configured");
  return raw.includes("\\n") ? raw.replace(/\\n/g, "\n") : raw;
}

// Build the install URL the admin clicks through. State carries the
// workspace_id so the callback knows which workspace the install belongs
// to (GitHub doesn't echo our state for installations the same way OAuth
// flows do — but it does on the App's setup URL).
export function buildAuthUrl(workspaceId: string): string {
  const slug = GITHUB_APP_SLUG();
  if (!slug) throw new Error("GITHUB_APP_SLUG is not configured");
  const params = new URLSearchParams({ state: signState("github", workspaceId) });
  return `https://github.com/apps/${slug}/installations/new?${params.toString()}`;
}

// GitHub's user authorization for the App, back to the callback with a code
// for verifyInstallOwnership. GitHub returns only code + state, so the
// installation id rides in the signed state. Null without the App's OAuth
// credentials, where ownership falls back to install recency (self-host only).
export function userAuthorizeUrl(workspaceId: string, installationId: string, redirectUri: string): string | null {
  const clientId = process.env.GITHUB_APP_CLIENT_ID?.trim();
  if (!clientId || !process.env.GITHUB_APP_CLIENT_SECRET?.trim()) return null;
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    state: signState("github", workspaceId, installationId),
  });
  return `https://github.com/login/oauth/authorize?${params.toString()}`;
}

// ─── App JWT + installation token ───────────────────────────

function base64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function mintAppJWT(): string {
  const appId = GITHUB_APP_ID();
  if (!appId) throw new Error("GITHUB_APP_ID is not configured");
  const now = Math.floor(Date.now() / 1000);
  // iat at -60s to tolerate clock skew on GitHub's side, exp at +10min.
  const header = { alg: "RS256", typ: "JWT" };
  const payload = { iat: now - 60, exp: now + 10 * 60, iss: appId };
  const signingInput = `${base64url(Buffer.from(JSON.stringify(header)))}.${base64url(Buffer.from(JSON.stringify(payload)))}`;
  const sig = createSign("RSA-SHA256").update(signingInput).sign(appPrivateKey());
  return `${signingInput}.${base64url(sig)}`;
}

// Module-level cache of installation tokens. Keyed by installation_id and the
// repositories the token reaches, so workspaces that share an installation
// never share a token unless they picked the same repositories.
type CachedToken = { token: string; expiresAt: number };
const tokenCache = new Map<string, CachedToken>();
const TOKEN_TTL_MS = 50 * 60 * 1000; // 50 min — installations are 60 min.

function requestToken(installId: string, repoIds: number[] | null): Promise<Response> {
  return fetch(`https://api.github.com/app/installations/${installId}/access_tokens`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${mintAppJWT()}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      ...(repoIds ? { "content-type": "application/json" } : {}),
    },
    ...(repoIds ? { body: JSON.stringify({ repository_ids: repoIds }) } : {}),
  });
}

export async function mintInstallationToken({ installId, repoIds }: GithubAccess): Promise<string> {
  // No picks means no access, never a token without a limit.
  if (repoIds?.length === 0) throw new Error("github_no_repos_picked");
  const cacheKey = repoIds ? `${installId}:${[...repoIds].sort((a, b) => a - b).join(",")}` : installId;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.token;

  let resp = await requestToken(installId, repoIds);
  // One pick that was deleted or taken out of the installation refuses the
  // whole list, so ask again for the ones that are left.
  if (resp.status === 422 && repoIds) {
    const live = new Set((await listInstallationRepos({ installId, repoIds: null })).map(r => r.id));
    const left = repoIds.filter(id => live.has(id));
    if (left.length === 0) throw new Error("github_picked_repos_gone");
    if (left.length < repoIds.length) resp = await requestToken(installId, left);
  }
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`github_installation_token_failed: ${resp.status} ${text.slice(0, 200)}`);
  }
  const data = (await resp.json()) as { token: string; expires_at: string };
  tokenCache.set(cacheKey, {
    token: data.token,
    expiresAt: Date.now() + TOKEN_TTL_MS,
  });
  return data.token;
}

// Used by the callback to fetch the account (org/user) the App was just
// installed into. The /app/installations/{id} endpoint requires the App
// JWT (NOT an installation token).
export type InstallationMeta = {
  account: { login: string; type: "User" | "Organization" };
  repositorySelection: "all" | "selected";
  created_at: string;
  updated_at: string;
};

export async function fetchInstallationMeta(installationId: string): Promise<InstallationMeta> {
  const appJwt = mintAppJWT();
  const resp = await fetch(`https://api.github.com/app/installations/${installationId}`, {
    headers: {
      authorization: `Bearer ${appJwt}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
    },
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`github_installation_meta_failed: ${resp.status} ${text.slice(0, 200)}`);
  }
  return (await resp.json()) as InstallationMeta;
}

// The callback's installation_id is a bare query parameter and the App JWT
// reads every installation of the App, so on its own it proves nothing about
// who finished the install: a workspace admin could replay their own state
// with another company's id. When the App's OAuth credentials are set, the
// callback carries a `code` (added by GitHub on a fresh install with "Request
// user authorization (OAuth) during installation" on, or by the user
// authorization the callback sends a codeless reconnect through); we trade it
// for a user-to-server token and require the installation in that user's GET
// /user/installations, as GitHub's setup-URL docs advise. Without them, Cloud
// binds nothing: one App serves every tenant and anyone can sign up, so another
// tenant could claim a fresh install there. Self-host passes only an install or
// update GitHub recorded in the last 10 minutes, which narrows a replay to that
// window but cannot rule it out.
//
// That listing includes anyone who can read a single repository. Enough for
// the first workspace on an installation, not to join one that another
// workspace holds: a joiner may use only repositories where their GitHub user
// is an administrator (withRepos), and nothing is proven without OAuth.
async function adminRepos(userToken: string, installationId: string): Promise<ScopedRepo[]> {
  const out: ScopedRepo[] = [];
  // ponytail: stops after 10 pages (1,000 repositories), like listInstallationRepos.
  for (let page = 1; page <= 10; page++) {
    const resp = await fetch(`https://api.github.com/user/installations/${installationId}/repositories?per_page=100&page=${page}`, {
      headers: {
        authorization: `Bearer ${userToken}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
      },
    });
    if (!resp.ok) throw new Error(`github_user_repos_failed: ${resp.status}`);
    const { repositories } = (await resp.json()) as { repositories: Array<{ id: number; full_name: string; permissions?: { admin?: boolean } }> };
    out.push(...repositories.filter(r => r.permissions?.admin === true).map(r => ({ id: r.id, name: r.full_name })));
    if (repositories.length < 100) break;
  }
  return out;
}

// Who signed in, kept so the list can grow without another sign-in. Null when
// GitHub doesn't say: the list is still right, it only won't grow by itself.
async function userId(userToken: string): Promise<number | null> {
  const resp = await fetch("https://api.github.com/user", {
    headers: { authorization: `Bearer ${userToken}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
  });
  const user = resp.ok ? (await resp.json()) as { id?: number } : null;
  return typeof user?.id === "number" ? user.id : null;
}

const INSTALL_FRESH_MS = 10 * 60 * 1000;
let warnedWeakOwnership = false;

export async function verifyInstallOwnership(
  installationId: string,
  meta: InstallationMeta,
  callback: { code: string | null; setupAction: string | null },
  withRepos = false,
): Promise<{ adminRepos: ScopedRepo[] | null; githubUserId?: number | null } | null> {
  const clientId = process.env.GITHUB_APP_CLIENT_ID?.trim();
  const clientSecret = process.env.GITHUB_APP_CLIENT_SECRET?.trim();
  if (clientId && clientSecret) {
    // No fallback once configured: dropping `code` must not downgrade the check.
    if (!callback.code) {
      log.warn("github install callback carried no OAuth code (user authorization declined or skipped)", { scope: "crumb/github" });
      return null;
    }
    try {
      const tokenResp = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: { accept: "application/json" },
        body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code: callback.code }),
      });
      const token = (await tokenResp.json()) as { access_token?: string; error?: string };
      if (!token.access_token) {
        log.warn("github user token exchange failed", { scope: "crumb/github", error: token.error ?? tokenResp.status });
        return null;
      }
      // ponytail: first page only; a user who can reach over 100 installations
      // of this App fails closed. Follow the Link header if that ever bites.
      const resp = await fetch("https://api.github.com/user/installations?per_page=100", {
        headers: {
          authorization: `Bearer ${token.access_token}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
        },
      });
      if (!resp.ok) return null;
      const data = (await resp.json()) as { installations: Array<{ id: number }> };
      if (!data.installations.some(i => String(i.id) === installationId)) return null;
      if (!withRepos) return { adminRepos: null };
      return { adminRepos: await adminRepos(token.access_token, installationId), githubUserId: await userId(token.access_token) };
    } catch (err) {
      log.warn("github install ownership check failed", { scope: "crumb/github", err });
      return null;
    }
  }

  if (isCloud()) {
    log.error("GITHUB_APP_CLIENT_ID and GITHUB_APP_CLIENT_SECRET are required on Cloud: GitHub installs can't be bound without them. Set them and enable \"Request user authorization (OAuth) during installation\" on the App.", { scope: "crumb/github" });
    return null;
  }
  if (!warnedWeakOwnership) {
    warnedWeakOwnership = true;
    log.warn("GITHUB_APP_CLIENT_ID/GITHUB_APP_CLIENT_SECRET not set: GitHub install ownership is only checked by install recency (10 min). Set them and enable \"Request user authorization (OAuth) during installation\" on the App.", { scope: "crumb/github" });
  }
  if (callback.setupAction !== "install" && callback.setupAction !== "update") return null;
  const now = Date.now();
  // A missing stamp parses to NaN and fails the comparison.
  return [meta.created_at, meta.updated_at].some(t => Math.abs(now - Date.parse(t)) <= INSTALL_FRESH_MS) ? { adminRepos: null } : null;
}

// ─── REST API ────────────────────────────────────────────────

async function ghFetch(access: GithubAccess, path: string, init?: RequestInit): Promise<Response> {
  const token = await mintInstallationToken(access);
  return fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      ...(init?.headers ?? {}),
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
    },
  });
}

// For callers outside this module (community ingest, status write-back).
export const githubApi = ghFetch;

export async function githubGraphql<T>(access: GithubAccess, query: string, variables: Record<string, unknown>): Promise<T> {
  const resp = await ghFetch(access, "/graphql", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  if (!resp.ok) throw new Error(`github_graphql_failed: ${resp.status}`);
  const data = (await resp.json()) as { data?: T; errors?: Array<{ message: string }> };
  if (!data.data) throw new Error(`github_graphql_failed: ${data.errors?.[0]?.message ?? "no data"}`);
  return data.data;
}

export type GithubRepo = { id: number; fullName: string };

// Every repository this access reaches, 100 (GitHub's maximum) a page.
// ponytail: stops after 10 pages (1,000 repositories).
export async function listInstallationRepos(access: GithubAccess): Promise<GithubRepo[]> {
  if (access.repoIds?.length === 0) return [];
  const repos: GithubRepo[] = [];
  for (let page = 1; page <= 10; page++) {
    const resp = await ghFetch(access, `/installation/repositories?per_page=100&page=${page}`);
    if (!resp.ok) throw new Error(`github_list_repos_failed: ${resp.status}`);
    const data = (await resp.json()) as { total_count?: number; repositories: Array<{ id: number; full_name: string }> };
    repos.push(...data.repositories.map(r => ({ id: r.id, fullName: r.full_name })));
    if (data.repositories.length < 100 || repos.length >= (data.total_count ?? Infinity)) break;
  }
  return repos;
}

// Which of these repositories a GitHub user administers now, asked with the
// installation's own token, so no user token is stored. By user id: a login
// can change hands. A repository GitHub doesn't answer for is left out.
// ponytail: checks the 100 newest (highest id); an older repository someone
// became an administrator of later needs a new sign-in.
const MAX_CHECKED = 100;
export async function administeredBy(installId: string, userId: number, repos: GithubRepo[]): Promise<GithubRepo[]> {
  if (repos.length === 0) return [];
  const access = { installId, repoIds: null };
  const who = await ghFetch(access, `/user/${userId}`);
  if (!who.ok) return [];
  const { login } = (await who.json()) as { login: string };
  const queue = [...repos].sort((a, b) => b.id - a.id).slice(0, MAX_CHECKED);
  const out: GithubRepo[] = [];
  await Promise.all(Array.from({ length: 10 }, async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      const resp = await ghFetch(access, `/repos/${r.fullName}/collaborators/${encodeURIComponent(login)}/permission`).catch(() => null);
      const p = resp?.ok ? (await resp.json()) as { permission?: string; user?: { id?: number } | null } : null;
      if (p?.permission === "admin" && p.user?.id === userId) out.push(r);
    }
  }));
  return out;
}

export type GithubIssueRef = {
  number: number;
  // GraphQL node id: survives a repository rename or transfer, unlike owner/repo#N.
  nodeId: string;
  url: string;
  title: string;
  state: string;
};

// The externalTicketId stored for a linked issue. Repo-qualified because a
// bare "#12" exists in every repo; the webhook matches on the same string.
export function issueTicketRef(ownerRepo: string, issueNumber: number): string {
  return `${ownerRepo}#${issueNumber}`;
}

export async function createIssue(
  access: GithubAccess,
  ownerRepo: string,
  input: { title: string; body?: string; labels?: string[] },
): Promise<GithubIssueRef> {
  const resp = await ghFetch(access, `/repos/${ownerRepo}/issues`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title: input.title,
      body: input.body,
      labels: input.labels,
    }),
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`github_issue_create_failed: ${resp.status} ${text.slice(0, 200)}`);
  }
  const data = (await resp.json()) as { number: number; node_id: string; html_url: string; title: string; state: string };
  return {
    number: data.number,
    nodeId: data.node_id,
    url: data.html_url,
    title: data.title,
    state: data.state,
  };
}

// One issue, for linking an existing one by URL. Null when the installation
// can't see it (another repo, or no such issue).
export async function fetchIssue(access: GithubAccess, ownerRepo: string, issueNumber: number): Promise<GithubIssueRef | null> {
  const resp = await ghFetch(access, `/repos/${ownerRepo}/issues/${issueNumber}`);
  if (resp.status === 404 || resp.status === 410) return null;
  if (!resp.ok) throw new Error(`github_issue_fetch_failed: ${resp.status}`);
  const data = (await resp.json()) as { number: number; node_id: string; html_url: string; title: string; state: string };
  return { number: data.number, nodeId: data.node_id, url: data.html_url, title: data.title, state: data.state };
}

export async function listRecentIssues(
  access: GithubAccess,
  ownerRepo: string,
  n: number = 10,
): Promise<Array<{ identifier: string; title: string; stateName: string }>> {
  const resp = await ghFetch(access, `/repos/${ownerRepo}/issues?state=all&per_page=${n}&sort=updated`);
  if (!resp.ok) return [];
  const data = (await resp.json()) as Array<{ number: number; title: string; state: string }>;
  return data.map(i => ({
    identifier: `#${i.number}`,
    title: i.title,
    stateName: i.state,
  }));
}

// Repo context for AI ticket drafting. README + top-level tree, capped.
// Fed into drafts for *any* provider when GitHub is connected — code lives
// in GitHub, tickets may live elsewhere.
export type RepoContext = { repo: string; readme: string | null; topLevelTree: string | null };

export async function getRepoContext(access: GithubAccess, ownerRepo: string): Promise<RepoContext> {
  let readme: string | null = null;
  let topLevelTree: string | null = null;

  // README — capped to 4000 chars in lib/ai/ticket.ts; we just fetch raw.
  try {
    const r = await ghFetch(access, `/repos/${ownerRepo}/readme`, {
      headers: { accept: "application/vnd.github.raw+json" },
    });
    if (r.ok) {
      const text = await r.text();
      readme = text.length > 8000 ? text.slice(0, 8000) : text;
    }
  } catch { /* non-fatal */ }

  // Top-level tree — `GET /repos/.../contents/` returns the root listing.
  try {
    const r = await ghFetch(access, `/repos/${ownerRepo}/contents/`);
    if (r.ok) {
      const data = (await r.json()) as Array<{ name: string; type: string }>;
      topLevelTree = data
        .filter(d => d.type === "dir" || d.type === "file")
        .map(d => d.type === "dir" ? `${d.name}/` : d.name)
        .join(", ");
    }
  } catch { /* non-fatal */ }

  return { repo: ownerRepo, readme, topLevelTree };
}

// Every file path on the default branch, for the product map scan. One call to
// the git trees API; GitHub truncates very large trees, and `truncated` says so.
export async function getRepoFileList(access: GithubAccess, ownerRepo: string): Promise<{ paths: string[]; truncated: boolean; branch: string } | null> {
  const meta = await ghFetch(access, `/repos/${ownerRepo}`);
  if (!meta.ok) return null;
  const branch = ((await meta.json()) as { default_branch?: string }).default_branch || "main";
  const r = await ghFetch(access, `/repos/${ownerRepo}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
  if (!r.ok) return null;
  const data = (await r.json()) as { tree?: Array<{ path: string; type: string }>; truncated?: boolean };
  return { paths: (data.tree ?? []).filter((t) => t.type === "blob").map((t) => t.path), truncated: !!data.truncated, branch };
}

// Webhook signature — `X-Hub-Signature-256: sha256=<hex>`.
export function verifyWebhook(rawBody: string, signatureHeader: string | null): boolean {
  const secret = GITHUB_WEBHOOK_SECRET();
  if (!secret || !signatureHeader) return false;
  const m = signatureHeader.match(/^sha256=([0-9a-f]+)$/i);
  if (!m) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(m[1], "hex");
  const b = Buffer.from(expected, "hex");
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
