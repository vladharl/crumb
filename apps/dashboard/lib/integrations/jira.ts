import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { db, workspaces, type Workspace } from "@crumb/db";
import { signState } from "./state";
import { seal, open } from "../crypto-at-rest";
import { clearProviderInstall, IntegrationAuthError, withoutAlert } from "./revoke";
import { isCloud } from "../tier";
import { log } from "../log";

// Atlassian Cloud OAuth 2.0 (3LO).
// Docs: https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/
//
// Two key Jira-specific gotchas:
//  1. cloud_id discovery via /accessible-resources is a SEPARATE step
//     after token exchange. We re-call it on every token refresh so a
//     user reinstalling against a different site doesn't silently 404
//     against the cached cloud_id. (See plan: "Highest risks", #1.)
//  2. Refresh tokens rotate. On refresh, store the NEW refresh_token
//     alongside the new access_token.

const AUTH_URL = "https://auth.atlassian.com/authorize";
const TOKEN_URL = "https://auth.atlassian.com/oauth/token";
const RESOURCES_URL = "https://api.atlassian.com/oauth/token/accessible-resources";

// Minimum scopes for "list + create issues + read project metadata".
// offline_access gets us the refresh token. Cloud also asks for
// manage:jira-webhook to register each install's status webhook (see
// ensureWebhook); self-host keeps the manual webhook, so its Atlassian app
// needs no new scope.
const SCOPES = [
  "read:jira-work",
  "write:jira-work",
  "read:jira-user",
  "offline_access",
].join(" ");

export function jiraConfigured(): boolean {
  return !!process.env.JIRA_CLIENT_ID?.trim() && !!process.env.JIRA_CLIENT_SECRET?.trim();
}

export const JIRA_CLIENT_ID = () => process.env.JIRA_CLIENT_ID?.trim() ?? null;
export const JIRA_CLIENT_SECRET = () => process.env.JIRA_CLIENT_SECRET?.trim() ?? null;
export const JIRA_REDIRECT_URL = () => process.env.JIRA_REDIRECT_URL?.trim() ?? null;
export const JIRA_WEBHOOK_SECRET = () => process.env.JIRA_WEBHOOK_SECRET?.trim() ?? null;

export function buildAuthUrl(workspaceId: string, redirectUrl: string): string {
  const clientId = JIRA_CLIENT_ID();
  if (!clientId) throw new Error("JIRA_CLIENT_ID is not configured");
  const params = new URLSearchParams({
    audience: "api.atlassian.com",
    client_id: clientId,
    scope: isCloud() ? `${SCOPES} manage:jira-webhook` : SCOPES,
    redirect_uri: redirectUrl,
    state: signState("jira", workspaceId),
    response_type: "code",
    prompt: "consent",
  });
  return `${AUTH_URL}?${params.toString()}`;
}

type TokenResponse = {
  access_token: string;
  refresh_token: string;
  expires_in: number; // seconds
  scope: string;
  token_type: "Bearer";
};

export async function exchangeCode(code: string, redirectUrl: string): Promise<TokenResponse> {
  const clientId = JIRA_CLIENT_ID();
  const clientSecret = JIRA_CLIENT_SECRET();
  if (!clientId || !clientSecret) throw new Error("JIRA creds not configured");

  const resp = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      grant_type: "authorization_code",
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: redirectUrl,
    }),
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`jira_token_exchange_failed: ${resp.status} ${text.slice(0, 200)}`);
  }
  return (await resp.json()) as TokenResponse;
}

// Atlassian's per-tenant cloud_id discovery. Called at install and on
// every refresh — the user may reinstall against a different site keeping
// the same refresh_token, in which case the cached cloud_id silently 404s.
// One login can reach several sites; the admin picks one (pickSite).
export type AccessibleResource = {
  id: string;        // cloud_id
  url: string;       // e.g. "https://acme.atlassian.net"
  name: string;
  scopes: string[];
};

export async function fetchAccessibleResources(accessToken: string): Promise<AccessibleResource[]> {
  const resp = await fetch(RESOURCES_URL, {
    headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`jira_resources_failed: ${resp.status} ${text.slice(0, 200)}`);
  }
  return (await resp.json()) as AccessibleResource[];
}

// The site a workspace uses: the one it has while the login still reaches it,
// else the login's only site. With several to choose from, none: the admin
// picks one on the Jira card (setJiraSite) instead of Crumb taking the first.
export function pickSite(resources: AccessibleResource[], cloudId: string | null): AccessibleResource | null {
  return resources.find(r => r.id === cloudId) ?? (resources.length === 1 ? resources[0] : null);
}

// Refresh path. ALWAYS re-discovers accessible resources and re-picks the
// site (pickSite), so a site the login lost isn't kept. Returns the fresh
// access token so the caller can immediately use it.
export async function refreshToken(workspaceId: string, currentRefreshToken: string, cloudId: string | null): Promise<{
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
  cloudId: string | null;
  siteUrl: string | null;
}> {
  const clientId = JIRA_CLIENT_ID();
  const clientSecret = JIRA_CLIENT_SECRET();
  if (!clientId || !clientSecret) throw new Error("JIRA creds not configured");

  const resp = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      grant_type: "refresh_token",
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: currentRefreshToken,
    }),
  });
  if (!resp.ok) {
    const text = await resp.text();
    // Only invalid_grant means the refresh token itself is dead (revoked,
    // expired, or the user reinstalled elsewhere; Atlassian sends it with a
    // 403). Clear the install so Settings shows "disconnected" instead of
    // failing every call forever. Anything else, a rejected client secret
    // included, would disconnect every Jira install in one sweep, so it fails
    // this call and the next one tries again (as HubSpot and Salesforce do).
    let error: unknown;
    try { error = JSON.parse(text)?.error; } catch { error = null; }
    if (error === "invalid_grant") {
      await clearProviderInstall(workspaceId, "jira");
      throw new IntegrationAuthError("jira", "invalid_grant");
    }
    throw new Error(`jira_refresh_failed: ${resp.status} ${text.slice(0, 200)}`);
  }
  const token = (await resp.json()) as TokenResponse;
  const expiresAt = new Date(Date.now() + token.expires_in * 1000);

  // Re-discover. The rotated tokens are saved even when no site is left to
  // use: the old refresh token is spent.
  const site = pickSite(await fetchAccessibleResources(token.access_token), cloudId);

  await db
    .update(workspaces)
    .set({
      jiraAccessToken:    seal(token.access_token),
      jiraRefreshToken:   seal(token.refresh_token),
      jiraTokenExpiresAt: expiresAt,
      jiraCloudId:        site?.id ?? null,
      jiraSiteUrl:        site?.url ?? null,
      // Another site has other projects. With no site the thread stops
      // offering Jira until the admin picks one (setJiraSite).
      ...(site?.id !== cloudId ? { jiraDefaultProjectKey: null } : {}),
      jiraInstalledAt:    site ? sql`coalesce(${workspaces.jiraInstalledAt}, now())` : null,
    })
    .where(eq(workspaces.id, workspaceId));

  return {
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    expiresAt,
    cloudId: site?.id ?? null,
    siteUrl: site?.url ?? null,
  };
}

type JiraTokens = {
  id: string;
  jiraAccessToken: string | null;
  jiraRefreshToken: string | null;
  jiraTokenExpiresAt: Date | null;
};

// A live access token (refreshed when within 60s of expiry) and the site the
// workspace uses, null while the admin hasn't picked one. The site is read
// fresh: the caller's row may predate a pick or a refresh.
async function liveToken(workspace: JiraTokens): Promise<{ accessToken: string; cloudId: string | null } | null> {
  if (!workspace.jiraAccessToken || !workspace.jiraRefreshToken) return null;
  const [row] = await db
    .select({ jiraCloudId: workspaces.jiraCloudId })
    .from(workspaces)
    .where(eq(workspaces.id, workspace.id))
    .limit(1);
  const cloudId = row?.jiraCloudId ?? null;
  const expSoon = !workspace.jiraTokenExpiresAt
    || workspace.jiraTokenExpiresAt.getTime() - Date.now() < 60_000;
  if (!expSoon) return { accessToken: open(workspace.jiraAccessToken), cloudId };
  const refreshed = await refreshToken(workspace.id, open(workspace.jiraRefreshToken), cloudId);
  return { accessToken: refreshed.accessToken, cloudId: refreshed.cloudId };
}

// Get a valid access token for an outbound API call, with its site.
async function getValidToken(workspace: JiraTokens): Promise<{ accessToken: string; cloudId: string } | null> {
  const t = await liveToken(workspace);
  return t?.cloudId ? { accessToken: t.accessToken, cloudId: t.cloudId } : null;
}

// The sites this workspace's Atlassian login reaches, with the token that
// reached them: the Jira card's site picker when there are several.
export async function jiraSites(workspace: JiraTokens): Promise<{ accessToken: string; sites: AccessibleResource[] } | null> {
  const t = await liveToken(workspace);
  return t && { accessToken: t.accessToken, sites: await fetchAccessibleResources(t.accessToken) };
}

// ─── REST API helpers ───────────────────────────────────────

function apiBase(cloudId: string): string {
  return `https://api.atlassian.com/ex/jira/${cloudId}/rest/api/3`;
}

export type JiraProject = { id: string; key: string; name: string };

export async function listProjects(workspace: Parameters<typeof getValidToken>[0]): Promise<JiraProject[]> {
  const t = await getValidToken(workspace);
  if (!t) return [];
  return listProjectsWithToken(t.cloudId, t.accessToken);
}

// Token-based variant — used right after the OAuth callback, before the
// workspace row holds the (sealed) tokens `getValidToken` would read. Every
// project on the site, 50 a page by name.
// ponytail: stops after 20 pages (1,000 projects).
export async function listProjectsWithToken(cloudId: string, accessToken: string): Promise<JiraProject[]> {
  const projects: JiraProject[] = [];
  for (let page = 0; page < 20; page++) {
    const resp = await fetch(`${apiBase(cloudId)}/project/search?maxResults=50&orderBy=name&startAt=${projects.length}`, {
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
    });
    if (!resp.ok) throw new Error(`jira_list_projects_failed: ${resp.status}`);
    const data = (await resp.json()) as { values: Array<{ id: string; key: string; name: string }>; isLast?: boolean };
    projects.push(...data.values.map(p => ({ id: p.id, key: p.key, name: p.name })));
    if (data.isLast !== false || data.values.length === 0) break;
  }
  return projects;
}

export type JiraIssueRef = {
  uid: string;             // issueUid: what the status webhook matches on
  key: string;             // "PROJ-123"
  url: string;
  title: string;
  statusName: string;
};

// Description in v3 must be ADF (Atlassian Document Format), not plain
// markdown. We wrap the markdown-ish body into a minimal ADF doc — a
// single paragraph per line. Fine for v1; a richer markdown→ADF mapping
// is a follow-up if vendors complain.
function bodyToAdf(body: string): unknown {
  const lines = body.split(/\r?\n/);
  return {
    type: "doc",
    version: 1,
    content: lines.map(line => ({
      type: "paragraph",
      content: line ? [{ type: "text", text: line }] : [],
    })),
  };
}

// How a linked issue is stored (items.external_ticket_uid) and matched: its
// ARI, Atlassian's id for it across sites. The numeric id alone repeats, as
// every site numbers from 10000, so a workspace that moved to another site
// would see the new site's issues land on links made on the old one. The
// cloud id, unlike the site URL, survives a site rename.
export function issueUid(cloudId: string, issueId: string): string {
  return `ari:cloud:jira:${cloudId}:issue/${issueId}`;
}

export async function createIssue(
  workspace: Parameters<typeof getValidToken>[0] & { jiraSiteUrl: string | null },
  input: { projectKey: string; title: string; description?: string; issueType?: string },
): Promise<JiraIssueRef> {
  const t = await getValidToken(workspace);
  if (!t) throw new Error("jira_not_authenticated");
  const resp = await fetch(`${apiBase(t.cloudId)}/issue`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${t.accessToken}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      fields: {
        project: { key: input.projectKey },
        summary: input.title,
        description: input.description ? bodyToAdf(input.description) : undefined,
        issuetype: { name: input.issueType ?? "Task" },
      },
    }),
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`jira_issue_create_failed: ${resp.status} ${text.slice(0, 200)}`);
  }
  const created = (await resp.json()) as { id: string; key: string; self: string };
  const url = workspace.jiraSiteUrl ? `${workspace.jiraSiteUrl}/browse/${created.key}` : created.self;
  return {
    uid: issueUid(t.cloudId, created.id),
    key: created.key,
    url,
    title: input.title,
    statusName: "To Do",
  };
}

export async function listRecentIssues(
  workspace: Parameters<typeof getValidToken>[0],
  projectKey: string,
  n: number = 10,
): Promise<Array<{ identifier: string; title: string; stateName: string }>> {
  const t = await getValidToken(workspace);
  if (!t) return [];
  const jql = encodeURIComponent(`project = "${projectKey}" ORDER BY updated DESC`);
  const resp = await fetch(`${apiBase(t.cloudId)}/search?jql=${jql}&maxResults=${n}&fields=summary,status`, {
    headers: { authorization: `Bearer ${t.accessToken}`, accept: "application/json" },
  });
  if (!resp.ok) return [];
  const data = (await resp.json()) as {
    issues: Array<{ key: string; fields: { summary: string; status: { name: string } } }>;
  };
  return data.issues.map(i => ({
    identifier: i.key,
    title: i.fields.summary,
    stateName: i.fields.status?.name ?? "—",
  }));
}

// ─── Status webhook ─────────────────────────────────────────
// OAuth 2.0 apps get no app-level webhook, so on Cloud each install
// registers its own through the REST API ("dynamic webhooks"), pointed at
// WEBHOOK_PATH?ws=<workspaceId>&t=<HMAC of the id under the client secret>.
// The webhook route only touches the items of the workspace whose token it
// verifies. Dynamic webhooks lapse 30 days after registration or the last
// refresh, so the daily maintenance sweep (api/v1/internal/replay-sweep)
// runs refreshWebhooks. Self-host instead takes a manual admin webhook
// signed with JIRA_WEBHOOK_SECRET (verifyWebhook below).

const WEBHOOK_PATH = "/api/integrations/jira/webhook";
// Dynamic-webhook JQL has no OR and no EMPTY, so "every issue, new projects
// included" is one webhook per operator against one existing project.
const ANCHOR_OPS = ["=", "!="];
// The issue fields whose changes reach the webhook: status, and fix versions
// for the release shown on the Engineering tile (and auto-ship on release).
const SYNC_FIELDS = ["status", "fixVersions"];

function webhookToken(workspaceId: string): string | null {
  const secret = JIRA_CLIENT_SECRET();
  return secret ? createHmac("sha256", secret).update(`jira-webhook.${workspaceId}`).digest("base64url") : null;
}

export function webhookUrl(origin: string, workspaceId: string): string | null {
  const t = webhookToken(workspaceId);
  return t ? `${origin}${WEBHOOK_PATH}?ws=${workspaceId}&t=${t}` : null;
}

export function verifyWebhookToken(workspaceId: string, token: string | null): boolean {
  const expected = webhookToken(workspaceId);
  if (!expected || !token) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export type WebhookResult = { ok: true } | { ok: false; reason: string };

function notSetUp(workspaceId: string, reason: string): WebhookResult {
  log.warn("jira status webhook not set up", { scope: "crumb/jira", workspaceId, reason });
  return { ok: false, reason };
}

// Extend this install's webhooks when they are in place: both at the current
// URL, anchored on a project that still exists. Otherwise (missing,
// half-registered, anchor deleted, or stale after an origin change or a
// rotated client secret) drop ours and register again; Jira allows one URL
// per user per site. Only webhooks carrying this workspace's id are touched,
// so another workspace connected to the same site keeps its own. With no
// origin (the sweep without CRUMB_APP_URL) it only extends. Never throws:
// the connection stands either way.
export async function ensureWebhook(
  workspaceId: string,
  t: { accessToken: string; cloudId: string },
  origin: string | null,
): Promise<WebhookResult> {
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${apiBase(t.cloudId)}/webhook${path}`, {
      method,
      headers: { authorization: `Bearer ${t.accessToken}`, accept: "application/json", "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  try {
    const list = await call("GET", "");
    if (!list.ok) return notSetUp(workspaceId, `list_failed_${list.status}`);
    const { values = [] } = (await list.json()) as { values?: Array<{ id: number; url: string; jqlFilter: string; fieldIdsFilter?: string[] }> };
    const ours = values.filter(w => URL.canParse(w.url) && new URL(w.url).searchParams.get("ws") === workspaceId);
    const ids = ours.map(w => w.id);
    const url = origin ? webhookUrl(origin, workspaceId) : null;
    const projects = await listProjectsWithToken(t.cloudId, t.accessToken);

    // Jira may hand the filter back normalized: match the anchor by key or id.
    // Registered before fix versions synced: register again with the new filter.
    const inPlace = ours.length === ANCHOR_OPS.length && ours.every(w => w.url === url)
      && ours.every(w => !w.fieldIdsFilter || SYNC_FIELDS.every(f => w.fieldIdsFilter!.includes(f)))
      && projects.some(p => ours.every(w => new RegExp(`\\b(${p.key}|${p.id})\\b`).test(w.jqlFilter)));
    if (inPlace || (!url && ids.length)) {
      const r = await call("PUT", "/refresh", { webhookIds: ids });
      return r.ok ? { ok: true } : notSetUp(workspaceId, `refresh_failed_${r.status}`);
    }
    if (!url) return notSetUp(workspaceId, "no_app_url");

    if (ids.length) {
      const r = await call("DELETE", "", { webhookIds: ids });
      if (!r.ok) return notSetUp(workspaceId, `delete_failed_${r.status}`);
    }
    const [anchor] = projects;
    if (!anchor) return notSetUp(workspaceId, "no_projects");
    const r = await call("POST", "", {
      url,
      webhooks: ANCHOR_OPS.map(op => ({
        events: ["jira:issue_updated"],
        fieldIdsFilter: SYNC_FIELDS,
        jqlFilter: `project ${op} "${anchor.key}"`,
      })),
    });
    if (!r.ok) return notSetUp(workspaceId, `register_failed_${r.status}`);
    const { webhookRegistrationResult = [] } = (await r.json()) as {
      webhookRegistrationResult?: Array<{ errors?: string[] }>;
    };
    const errors = webhookRegistrationResult.flatMap(x => x.errors ?? []).join("; ");
    // Atlassian's messages may quote the URL; keep its token out of the logs.
    return errors
      ? notSetUp(workspaceId, `register_rejected: ${errors.replace(/([?&]t=)[\w-]+/g, "$1***").slice(0, 200)}`)
      : { ok: true };
  } catch (err) {
    return notSetUp(workspaceId, err instanceof Error ? err.message.slice(0, 200) : "error");
  }
}

// Whether this install's webhook is in place, kept as integration_alerts.jira
// with reason "no_sync" (cleared once it is) for statusSyncReady. Only while
// connected, so the alert a disconnect leaves is never overwritten.
async function recordSync(workspaceId: string, ok: boolean): Promise<void> {
  const alert = JSON.stringify({ reason: "no_sync", at: new Date().toISOString() });
  try {
    await db
      .update(workspaces)
      .set({
        integrationAlerts: ok
          ? withoutAlert("jira")
          : sql`coalesce(${workspaces.integrationAlerts}, '{}'::jsonb) || jsonb_build_object('jira', ${alert}::jsonb)`,
      })
      .where(and(eq(workspaces.id, workspaceId), isNotNull(workspaces.jiraAccessToken)));
  } catch (err) {
    log.warn("jira status sync state not saved", { scope: "crumb/jira", workspaceId, err });
  }
}

// Whether Jira can tell this workspace about status changes: on Cloud through
// the webhook this install registered, on self-host through the admin's
// webhook signed with JIRA_WEBHOOK_SECRET.
export function statusSyncReady(ws: Pick<Workspace, "integrationAlerts">): boolean {
  return isCloud()
    ? !!JIRA_CLIENT_SECRET() && ws.integrationAlerts?.jira?.reason !== "no_sync"
    : !!JIRA_WEBHOOK_SECRET();
}

// The rest of connecting, once the site is known (at the callback, or when the
// admin picks one of several): the default project when the site has only
// one, and on Cloud this install's status webhook. Neither can undo the
// connect. False when status sync couldn't be set up.
export async function setUpSite(
  workspaceId: string,
  t: { accessToken: string; cloudId: string },
  origin: string | null,
): Promise<boolean> {
  try {
    const projects = await listProjectsWithToken(t.cloudId, t.accessToken);
    if (projects.length === 1) {
      await db.update(workspaces).set({ jiraDefaultProjectKey: projects[0].key }).where(eq(workspaces.id, workspaceId));
    }
  } catch (err) {
    log.warn("jira project pre-select failed (non-fatal)", { scope: "crumb/jira", err });
  }
  if (!isCloud()) return true;
  const hook = await ensureWebhook(workspaceId, t, origin);
  await recordSync(workspaceId, hook.ok);
  return hook.ok;
}

// The maintenance sweep's step. The origin is CRUMB_APP_URL alone: a cron
// request's own host is the internal address.
// ponytail: one failed sweep flags the install until the next one succeeds,
// a transient error included. Count failures in a row if that ever misleads.
export async function refreshWebhooks(): Promise<Array<{ workspace: string } & WebhookResult>> {
  if (!isCloud()) return [];
  const origin = process.env.CRUMB_APP_URL?.trim().replace(/\/+$/, "") || null;
  const rows = await db
    .select({
      id: workspaces.id,
      slug: workspaces.slug,
      jiraAccessToken: workspaces.jiraAccessToken,
      jiraRefreshToken: workspaces.jiraRefreshToken,
      jiraTokenExpiresAt: workspaces.jiraTokenExpiresAt,
    })
    .from(workspaces)
    .where(isNotNull(workspaces.jiraAccessToken));
  const results: Array<{ workspace: string } & WebhookResult> = [];
  for (const ws of rows) {
    const t = await getValidToken(ws).catch(() => null);
    if (!t) {
      results.push({ workspace: ws.slug, ...notSetUp(ws.id, "no_token") });
      continue;
    }
    const hook = await ensureWebhook(ws.id, t, origin);
    await recordSync(ws.id, hook.ok);
    results.push({ workspace: ws.slug, ...hook });
  }
  return results;
}

// Manual admin webhook (self-host). Atlassian sends `X-Hub-Signature` with
// format `sha256=<hex>` when the webhook is configured with a secret.
export function verifyWebhook(rawBody: string, signatureHeader: string | null): boolean {
  const secret = JIRA_WEBHOOK_SECRET();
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

// ─── two-way sync ────────────────────────────────────────────

type JiraWs = Parameters<typeof getValidToken>[0] & { jiraSiteUrl: string | null };

async function jiraFetch(workspace: JiraWs, path: string, init?: RequestInit): Promise<Response> {
  const t = await getValidToken(workspace);
  if (!t) throw new Error("jira_not_authenticated");
  return fetch(`${apiBase(t.cloudId)}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${t.accessToken}`,
      accept: "application/json",
      ...(init?.body ? { "content-type": "application/json" } : {}),
    },
  });
}

// Jira's status category key as Crumb's todo | doing | done.
export function statusCategory(key: string | null | undefined): "todo" | "doing" | "done" | null {
  if (key === "done") return "done";
  if (key === "indeterminate") return "doing";
  if (key === "new") return "todo";
  return null;
}

// Fix versions as one display string; released when every one of them is.
export function fixVersionsLabel(versions: Array<{ name: string; released?: boolean }> | null | undefined): {
  release: string | null; released: boolean;
} {
  const v = versions ?? [];
  return { release: v.length ? v.map(x => x.name).join(", ") : null, released: v.length > 0 && v.every(x => x.released) };
}

export type JiraIssueDetail = JiraIssueRef & {
  statusCategory: "todo" | "doing" | "done" | null;
  project: string | null;
  release: string | null;
  released: boolean;
};

export async function fetchIssueDetail(workspace: JiraWs, key: string): Promise<JiraIssueDetail | null> {
  const t = await getValidToken(workspace);
  if (!t) throw new Error("jira_not_authenticated");
  const resp = await jiraFetch(workspace, `/issue/${encodeURIComponent(key)}?fields=summary,status,project,fixVersions`);
  if (resp.status === 404) return null;
  if (!resp.ok) throw new Error(`jira_issue_fetch_failed: ${resp.status}`);
  const i = (await resp.json()) as {
    id: string; key: string; self: string;
    fields: {
      summary: string;
      status?: { name: string; statusCategory?: { key: string } };
      project?: { key: string };
      fixVersions?: Array<{ name: string; released?: boolean }>;
    };
  };
  const fv = fixVersionsLabel(i.fields.fixVersions);
  return {
    uid: issueUid(t.cloudId, i.id),
    key: i.key,
    url: workspace.jiraSiteUrl ? `${workspace.jiraSiteUrl}/browse/${i.key}` : i.self,
    title: i.fields.summary,
    statusName: i.fields.status?.name ?? "—",
    statusCategory: statusCategory(i.fields.status?.statusCategory?.key),
    project: i.fields.project?.key ?? null,
    release: fv.release,
    released: fv.released,
  };
}

// The statuses a project's issues can be in (all issue types, deduplicated by
// name), for the status mapping picker.
export async function listProjectStatuses(workspace: JiraWs, projectKey: string): Promise<Array<{ name: string; category: string | null }>> {
  const resp = await jiraFetch(workspace, `/project/${encodeURIComponent(projectKey)}/statuses`);
  if (!resp.ok) throw new Error(`jira_statuses_failed: ${resp.status}`);
  const types = (await resp.json()) as Array<{ statuses: Array<{ name: string; statusCategory?: { key: string } }> }>;
  const seen = new Map<string, string | null>();
  for (const t of types) for (const s of t.statuses) if (!seen.has(s.name)) seen.set(s.name, s.statusCategory?.key ?? null);
  return [...seen].map(([name, category]) => ({ name, category }));
}

// Move an issue to the status named `target`, through whichever transition
// leads there from where it is now. False when no transition does (the
// workflow doesn't allow that move from the current status).
export async function transitionTo(workspace: JiraWs, key: string, target: string): Promise<boolean> {
  const list = await jiraFetch(workspace, `/issue/${encodeURIComponent(key)}/transitions`);
  if (!list.ok) throw new Error(`jira_transitions_failed: ${list.status}`);
  const { transitions } = (await list.json()) as { transitions: Array<{ id: string; to: { name: string } }> };
  const tr = transitions.find(t => t.to.name.toLowerCase() === target.toLowerCase());
  if (!tr) return false;
  const resp = await jiraFetch(workspace, `/issue/${encodeURIComponent(key)}/transitions`, {
    method: "POST",
    body: JSON.stringify({ transition: { id: tr.id } }),
  });
  if (!resp.ok) throw new Error(`jira_transition_failed: ${resp.status}`);
  return true;
}

// The evidence comment: create once, then edit in place (ADF body).
export async function upsertComment(workspace: JiraWs, key: string, commentId: string | null, body: string): Promise<string> {
  const payload = JSON.stringify({ body: bodyToAdf(body) });
  if (commentId) {
    const r = await jiraFetch(workspace, `/issue/${encodeURIComponent(key)}/comment/${encodeURIComponent(commentId)}`, { method: "PUT", body: payload });
    if (r.ok) return commentId;
    if (r.status !== 404) throw new Error(`jira_comment_update_failed: ${r.status}`);
  }
  const r = await jiraFetch(workspace, `/issue/${encodeURIComponent(key)}/comment`, { method: "POST", body: payload });
  if (!r.ok) throw new Error(`jira_comment_failed: ${r.status}`);
  return ((await r.json()) as { id: string }).id;
}
