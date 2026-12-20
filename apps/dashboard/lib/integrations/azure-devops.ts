import "server-only";
import type { TrackerConfig } from "@crumb/db";
import { open } from "@/lib/crypto-at-rest";
import { TrackerAuthError } from "./trackers";

// Azure DevOps Boards over REST, with a personal access token (Work Items:
// Read & write). Docs:
//   https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/work-items
//   https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/comments/add
// A token is sent as Basic auth with an empty user name.

export type AdoConfig = NonNullable<TrackerConfig["azureDevops"]>;
type Cat = "todo" | "doing" | "done" | "canceled";

const API = "7.1";
const COMMENTS_API = "7.0-preview.3";

// Outside production, CRUMB_TRACKER_TEST_ORIGIN points every call at a local
// stand-in (tests and screenshots). Ignored in production builds.
function base(cfg: Pick<AdoConfig, "org">): string {
  const t = process.env.NODE_ENV !== "production" ? process.env.CRUMB_TRACKER_TEST_ORIGIN?.trim() : "";
  return t ? `${t}/ado/${encodeURIComponent(cfg.org)}` : `https://dev.azure.com/${encodeURIComponent(cfg.org)}`;
}

// "https://dev.azure.com/acme/", "acme.visualstudio.com" or "acme" → "acme".
export function cleanAdoOrg(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  const m = s.match(/^(?:https:\/\/)?dev\.azure\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,49})\/?/i)
    ?? s.match(/^(?:https:\/\/)?([A-Za-z0-9][A-Za-z0-9-]{0,49})\.visualstudio\.com\/?/i)
    ?? s.match(/^([A-Za-z0-9][A-Za-z0-9-]{0,49})$/);
  return m ? m[1]! : null;
}

async function call<T>(cfg: AdoConfig, method: string, path: string, body?: unknown, contentType = "application/json"): Promise<T> {
  const r = await fetch(`${base(cfg)}${path}`, {
    method,
    headers: {
      authorization: `Basic ${Buffer.from(`:${open(cfg.pat)}`).toString("base64")}`,
      accept: "application/json",
      ...(body !== undefined ? { "content-type": contentType } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
    redirect: "manual",
  });
  // A bad or expired token answers 401, or 203 with a sign-in page.
  if (r.status === 401 || r.status === 203 || (r.status >= 300 && r.status < 400)) throw new TrackerAuthError("azure_devops");
  if (!r.ok) throw new Error(`azure_devops ${method} ${path.split("?")[0]} ${r.status} ${(await r.text().catch(() => "")).slice(0, 160)}`);
  return r.json() as Promise<T>;
}

const enc = encodeURIComponent;

export async function listProjects(cfg: AdoConfig): Promise<Array<{ id: string; name: string }>> {
  const r = await call<{ value: Array<{ id: string; name: string }> }>(cfg, "GET", `/_apis/projects?api-version=${API}&$top=200`);
  return r.value.map(p => ({ id: p.id, name: p.name })).sort((a, b) => a.name.localeCompare(b.name));
}

export async function listTypes(cfg: AdoConfig, project: string): Promise<string[]> {
  const r = await call<{ value: Array<{ name: string; isDisabled?: boolean }> }>(cfg, "GET", `/${enc(project)}/_apis/wit/workitemtypes?api-version=${API}`);
  return r.value.filter(t => !t.isDisabled).map(t => t.name);
}

// The type's states with their category (Proposed, InProgress, Resolved,
// Completed, Removed).
export async function listStates(cfg: AdoConfig, project: string, type: string): Promise<Array<{ name: string; category: Cat | null }>> {
  const r = await call<{ value: Array<{ name: string; category?: string }> }>(cfg, "GET", `/${enc(project)}/_apis/wit/workitemtypes/${enc(type)}/states?api-version=${API}`);
  return r.value.map(s => ({ name: s.name, category: adoCategory(s.category) }));
}

export function adoCategory(c: string | null | undefined): Cat | null {
  switch ((c ?? "").toLowerCase()) {
    case "proposed": return "todo";
    case "inprogress": return "doing";
    case "resolved":
    case "completed": return "done";
    case "removed": return "canceled";
    default: return null;
  }
}

export type AdoItem = { id: number; key: string; title: string; state: string; type: string; project: string; url: string };

type Raw = { id: number; fields: Record<string, unknown>; _links?: { html?: { href?: string } } };

function toItem(cfg: AdoConfig, w: Raw): AdoItem {
  const project = String(w.fields["System.TeamProject"] ?? "");
  return {
    id: w.id,
    key: `AB#${w.id}`,
    title: String(w.fields["System.Title"] ?? ""),
    state: String(w.fields["System.State"] ?? ""),
    type: String(w.fields["System.WorkItemType"] ?? ""),
    project,
    url: w._links?.html?.href ?? `https://dev.azure.com/${enc(cfg.org)}/${enc(project)}/_workitems/edit/${w.id}`,
  };
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// Plain text (with **bold**, as Crumb's evidence note writes it) to the HTML
// Azure DevOps fields and comments take.
const toHtml = (text: string) => text.split(/\n{2,}/).filter(p => p.trim())
  .map(p => `<p>${escapeHtml(p).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/\n/g, "<br>")}</p>`).join("");

export async function createWorkItem(cfg: AdoConfig, project: string, type: string, title: string, description: string): Promise<AdoItem> {
  const w = await call<Raw>(cfg, "POST", `/${enc(project)}/_apis/wit/workitems/$${enc(type)}?api-version=${API}`, [
    { op: "add", path: "/fields/System.Title", value: title.slice(0, 255) },
    { op: "add", path: "/fields/System.Description", value: toHtml(description) },
  ], "application/json-patch+json");
  return toItem(cfg, w);
}

export async function getWorkItem(cfg: AdoConfig, id: number): Promise<AdoItem | null> {
  try {
    return toItem(cfg, await call<Raw>(cfg, "GET", `/_apis/wit/workitems/${id}?api-version=${API}&$expand=links`));
  } catch (err) {
    if (err instanceof Error && / 404 /.test(err.message)) return null;
    throw err;
  }
}

// Up to 200 at once, for the sync sweep.
export async function getWorkItems(cfg: AdoConfig, ids: number[]): Promise<AdoItem[]> {
  if (!ids.length) return [];
  const out: AdoItem[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const r = await call<{ value: Raw[] }>(cfg, "GET", `/_apis/wit/workitems?ids=${ids.slice(i, i + 200).join(",")}&errorPolicy=omit&$expand=links&api-version=${API}`);
    out.push(...r.value.filter(Boolean).map(w => toItem(cfg, w)));
  }
  return out;
}

export async function setState(cfg: AdoConfig, id: number, state: string): Promise<void> {
  await call(cfg, "PATCH", `/_apis/wit/workitems/${id}?api-version=${API}`,
    [{ op: "add", path: "/fields/System.State", value: state }], "application/json-patch+json");
}

// Recent titles, for the AI ticket draft's voice.
export async function listRecent(cfg: AdoConfig, project: string, n = 10): Promise<Array<{ identifier: string; title: string; stateName: string }>> {
  const q = await call<{ workItems: Array<{ id: number }> }>(cfg, "POST", `/${enc(project)}/_apis/wit/wiql?api-version=${API}&$top=${n}`, {
    query: "SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project ORDER BY [System.CreatedDate] DESC",
  });
  const items = await getWorkItems(cfg, q.workItems.slice(0, n).map(w => w.id));
  return items.map(i => ({ identifier: i.key, title: i.title, stateName: i.state }));
}

export async function upsertComment(cfg: AdoConfig, project: string, id: number, commentId: string | null, text: string): Promise<string> {
  const path = `/${enc(project)}/_apis/wit/workItems/${id}/comments`;
  const body = { text: toHtml(text) };
  if (commentId) {
    try {
      await call(cfg, "PATCH", `${path}/${enc(commentId)}?api-version=${COMMENTS_API}`, body);
      return commentId;
    } catch (err) {
      if (!(err instanceof Error && / 404 /.test(err.message))) throw err;
    }
  }
  const c = await call<{ id: number }>(cfg, "POST", `${path}?api-version=${COMMENTS_API}`, body);
  return String(c.id);
}

// A pasted work item link or key: .../_workitems/edit/42, AB#42, #42 or 42.
export function parseAdoRef(ref: string, org: string): number | null {
  const s = ref.trim();
  const url = s.match(/^https:\/\/(?:dev\.azure\.com\/([^/]+)|([^./]+)\.visualstudio\.com)\/.*?_workitems\/edit\/(\d+)/i);
  if (url) return (url[1] ?? url[2])!.toLowerCase() === org.toLowerCase() ? Number(url[3]) : null;
  const key = s.match(/^(?:AB)?#?(\d{1,9})$/i);
  return key ? Number(key[1]) : null;
}

export const adoUid = (cfg: Pick<AdoConfig, "org">, id: number) => `${cfg.org.toLowerCase()}:${id}`;
