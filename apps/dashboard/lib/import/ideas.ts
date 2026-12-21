// Ideas tools → Crumb: Aha! Ideas, Canny and Salesforce Experience Cloud ideas.
// All three keep the same shape, an idea with the people who voted for it, so
// one planner turns each into the plan the Productboard import already writes:
//
//   idea tool                    Crumb
//   board / category        →    product area
//   idea (post)             →    initiative, with its status
//   author and each voter   →    a request under their company's account,
//                                linked to the idea's initiative
//
// So "how many accounts ask for this" in Crumb is the idea's voters by account.
// Each request's source URL is the idea's URL plus "#vote-<id>", so running
// the import again adds only new votes.
// ponytail: field names follow each vendor's public API reference (Canny v1
// boards/posts/votes list, Aha! v1 ideas + endorsements, Salesforce Idea and
// Vote objects); untested against a live account. Unknown shapes are skipped.

import { htmlToText, type ImportPlan, type PlannedArea, type PlannedInitiative, type PlannedRequest } from "./productboard";
import { mapStatus } from "./requests";
import { FREE_MAIL } from "@/lib/account-match";

// A company name from a work address: "pinedrop" of tao@pinedrop.com -> "Pinedrop".
const companyFromDomain = (d: string) => { const root = d.split(".")[0]!; return root.charAt(0).toUpperCase() + root.slice(1); };

export type IdeaPerson = { id: string; email?: string | null; name?: string | null; company?: string | null; at?: string | null };
export type Idea = {
  id: string;
  title?: string | null;
  body?: string | null; // HTML or text
  status?: string | null;
  url?: string | null;
  area?: string | null;
  createdAt?: string | null;
  author?: IdeaPerson | null;
  votes: IdeaPerson[];
};
export type IdeaTool = "aha" | "canny" | "experience_cloud";
export const IDEA_TOOL_LABEL: Record<IdeaTool, string> = { aha: "Aha!", canny: "Canny", experience_cloud: "Experience Cloud" };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "unknown";
const https = (u: string | null | undefined) => (u && /^https:\/\/[^\s]+$/.test(u) ? u : null);

function initiativeStatus(name: string | null | undefined): PlannedInitiative["status"] {
  const s = mapStatus(name ?? "");
  if (s === "shipped") return "shipped";
  if (s === "progress") return "in_progress";
  if (s === "declined") return "parked";
  return "open";
}

export function planIdeas(tool: IdeaTool, ideas: Idea[]): ImportPlan {
  const label = IDEA_TOOL_LABEL[tool];
  const areas: PlannedArea[] = [];
  const areaKey = new Map<string, string>();
  const initiatives: PlannedInitiative[] = [];
  const requests: PlannedRequest[] = [];
  const accountNames = new Set<string>();
  let noTitle = 0;

  for (const idea of ideas) {
    const body = htmlToText(idea.body ?? "");
    const title = (idea.title?.trim() || body.split("\n").find(l => l.trim())?.trim() || "").slice(0, 300);
    if (!title || !idea.id) { noTitle++; continue; }
    const areaName = idea.area?.trim().slice(0, 80);
    let key: string | null = null;
    if (areaName) {
      key = areaKey.get(areaName.toLowerCase()) ?? null;
      if (!key) { key = `a:${areaKey.size}`; areaKey.set(areaName.toLowerCase(), key); areas.push({ key, name: areaName, parentKey: null }); }
    }
    const featureId = `${tool}:${idea.id}`;
    initiatives.push({ featureId, name: title.slice(0, 200), description: body.slice(0, 5000), status: initiativeStatus(idea.status), areaKey: key });

    const url = https(idea.url);
    const status = mapStatus(idea.status ?? "");
    // The author asked first; a voter who is also the author counts once.
    const people = [...(idea.author ? [{ ...idea.author, id: `author-${idea.author.id}`, at: idea.author.at ?? idea.createdAt }] : []), ...idea.votes];
    const seen = new Set<string>();
    for (const p of people) {
      const rawEmail = (p.email ?? "").trim().toLowerCase();
      const email = EMAIL_RE.test(rawEmail) ? rawEmail : null;
      const who = email ?? `id:${p.id.replace(/^author-/, "")}`;
      if (seen.has(who)) continue;
      seen.add(who);
      const domain = email?.split("@")[1];
      const company = (p.company?.trim() || (domain && !FREE_MAIL.has(domain) ? companyFromDomain(domain) : "") || `${label} voters`).slice(0, 200);
      accountNames.add(company);
      requests.push({
        noteId: `${idea.id}:${p.id}`,
        title,
        body: [body, p.id.startsWith("author-") ? `Posted in ${label}.` : `Voted in ${label}.`].filter(Boolean).join("\n\n").slice(0, 20_000),
        // No address: one stand-in contact per company, never emailed.
        email: email ?? `${tool.replace("_", "-")}+${slug(company)}@import.invalid`,
        author: (p.name ?? "").trim().slice(0, 200),
        company,
        featureId,
        status,
        url: url ? `${url}#vote-${encodeURIComponent(p.id)}` : null,
        createdAt: p.at ?? idea.createdAt ?? null,
      });
    }
  }
  return { areas, initiatives, requests, accounts: [...accountNames], skipped: { noTitle, archived: 0 } };
}

// ─── fetch ───────────────────────────────────────────────────

export class IdeaToolAuthError extends Error {}
const MAX_IDEAS = 5000;
const MAX_VOTES = 2000; // per idea

// Outside production, CRUMB_IMPORT_TEST_ORIGIN points Canny and Aha! at a
// local stand-in.
const testOrigin = () => (process.env.NODE_ENV !== "production" ? process.env.CRUMB_IMPORT_TEST_ORIGIN?.trim() : "") || "";

async function json<T>(resp: Response, what: string): Promise<T> {
  if (resp.status === 401 || resp.status === 403) throw new IdeaToolAuthError(what);
  if (!resp.ok) throw new Error(`${what}_${resp.status}`);
  return (await resp.json()) as T;
}

// Canny: POST JSON with the secret key; skip/limit pages with hasMore.
type CannyUser = { id?: string; email?: string | null; name?: string | null; companies?: Array<{ name?: string | null }> | null } | null;
export async function fetchCanny(apiKey: string): Promise<Idea[]> {
  const base = testOrigin() ? `${testOrigin()}/canny` : "https://canny.io";
  const post = <T>(path: string, body: Record<string, unknown>) =>
    fetch(`${base}/api/v1/${path}`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ apiKey, ...body }) })
      .then(r => json<T>(r, "canny"));
  const person = (u: CannyUser, id: string, at?: string | null): IdeaPerson => ({
    id: u?.id ?? id, email: u?.email, name: u?.name, company: u?.companies?.find(c => c?.name?.trim())?.name ?? null, at,
  });
  const out: Idea[] = [];
  const { boards = [] } = await post<{ boards?: Array<{ id: string; name?: string; isPrivate?: boolean }> }>("boards/list", {});
  for (const b of boards) {
    for (let skip = 0; out.length < MAX_IDEAS; skip += 100) {
      const page = await post<{ posts?: Array<Record<string, any>>; hasMore?: boolean }>("posts/list", { boardID: b.id, limit: 100, skip });
      for (const p of page.posts ?? []) {
        if (!p?.id) continue;
        const votes: IdeaPerson[] = [];
        for (let vs = 0; vs < MAX_VOTES; vs += 100) {
          const v = await post<{ votes?: Array<{ id: string; voter?: CannyUser; created?: string }>; hasMore?: boolean }>("votes/list", { postID: p.id, limit: 100, skip: vs });
          for (const x of v.votes ?? []) if (x?.id) votes.push(person(x.voter ?? null, x.id, x.created));
          if (!v.hasMore) break;
        }
        out.push({
          id: String(p.id), title: p.title, body: p.details, status: p.status, url: p.url,
          area: p.category?.name || b.name, createdAt: p.created,
          author: p.author ? person(p.author, `author-${p.id}`, p.created) : null,
          votes: votes.filter(v => v.id !== p.author?.id),
        });
      }
      if (!page.hasMore) break;
    }
  }
  return out;
}

// Aha!: GET with a bearer key on <subdomain>.aha.io; page/per_page pages.
type AhaUser = { id?: string | number; name?: string | null; email?: string | null } | null | undefined;
export const AHA_SUBDOMAIN = /^[a-z0-9][a-z0-9-]{0,62}$/;
export async function fetchAha(subdomain: string, apiKey: string): Promise<Idea[]> {
  const sub = subdomain.trim().toLowerCase().replace(/\.aha\.io$/, "");
  if (!AHA_SUBDOMAIN.test(sub)) throw new IdeaToolAuthError("aha_subdomain");
  const base = testOrigin() ? `${testOrigin()}/aha/${sub}` : `https://${sub}.aha.io`;
  const get = <T>(path: string) =>
    fetch(`${base}/api/v1/${path}`, { headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" } }).then(r => json<T>(r, "aha"));
  const out: Idea[] = [];
  const fields = "reference_num,name,description,workflow_status,categories,created_at,url,created_by_portal_user,created_by_idea_user,idea_organization";
  for (let page = 1; out.length < MAX_IDEAS; page++) {
    const r = await get<{ ideas?: Array<Record<string, any>>; pagination?: { total_pages?: number } }>(`ideas?page=${page}&per_page=100&fields=${fields}`);
    for (const i of r.ideas ?? []) {
      const key = String(i.reference_num ?? i.id ?? "");
      if (!key) continue;
      const votes: IdeaPerson[] = [];
      for (let vp = 1; votes.length < MAX_VOTES; vp++) {
        const e = await get<{ idea_endorsements?: Array<Record<string, any>>; pagination?: { total_pages?: number } }>(`ideas/${encodeURIComponent(key)}/endorsements?page=${vp}&per_page=100`);
        for (const x of e.idea_endorsements ?? []) {
          const u: AhaUser = x.endorsed_by_portal_user ?? x.endorsed_by_idea_user ?? x.idea_user;
          if (!x?.id) continue;
          votes.push({ id: String(x.id), email: u?.email ?? x.email, name: u?.name, company: x.idea_organization?.name ?? null, at: x.created_at });
        }
        if (!e.pagination?.total_pages || vp >= e.pagination.total_pages) break;
      }
      const by: AhaUser = i.created_by_portal_user ?? i.created_by_idea_user;
      out.push({
        id: key, title: i.name, body: i.description?.body ?? i.description, status: i.workflow_status?.name, url: i.url,
        area: i.categories?.[0]?.name ?? null, createdAt: i.created_at,
        author: by ? { id: String(by.id ?? key), email: by.email, name: by.name, company: i.idea_organization?.name ?? null, at: i.created_at } : null,
        votes,
      });
    }
    if (!r.pagination?.total_pages || page >= r.pagination.total_pages) break;
  }
  return out;
}

// Experience Cloud ideas: the Idea and Vote objects, read through the
// workspace's Salesforce connection.
type SfUser = { Name?: string | null; Email?: string | null; Contact?: { Account?: { Name?: string | null } | null } | null } | null;
type SfQuery = { instanceUrl: string; query<T>(soql: string): AsyncGenerator<T[]> };
export async function fetchSalesforceIdeas(sf: SfQuery): Promise<Idea[]> {
  const ideas = new Map<string, Idea>();
  for await (const rows of sf.query<{ Id: string; Title?: string; Body?: string; Status?: string; Categories?: string; CreatedDate?: string; CreatedById?: string; CreatedBy?: SfUser }>(
    "SELECT Id, Title, Body, Status, Categories, CreatedDate, CreatedById, CreatedBy.Name, CreatedBy.Email, CreatedBy.Contact.Account.Name FROM Idea ORDER BY CreatedDate LIMIT 5000",
  )) {
    for (const r of rows) {
      ideas.set(r.Id, {
        id: r.Id, title: r.Title, body: r.Body, status: r.Status, url: `${sf.instanceUrl}/${r.Id}`,
        area: r.Categories?.split(";")[0] ?? null, createdAt: r.CreatedDate,
        author: { id: r.CreatedById ?? r.Id, email: r.CreatedBy?.Email, name: r.CreatedBy?.Name, company: r.CreatedBy?.Contact?.Account?.Name ?? null, at: r.CreatedDate },
        votes: [],
      });
    }
  }
  if (!ideas.size) return [];
  for await (const rows of sf.query<{ Id: string; ParentId: string; CreatedById?: string; CreatedDate?: string; CreatedBy?: SfUser }>(
    "SELECT Id, ParentId, CreatedById, CreatedDate, CreatedBy.Name, CreatedBy.Email, CreatedBy.Contact.Account.Name FROM Vote WHERE Type = 'Up' AND Parent.Type = 'Idea'",
  )) {
    for (const v of rows) {
      const idea = ideas.get(v.ParentId);
      if (!idea || v.CreatedById === idea.author?.id) continue;
      idea.votes.push({ id: v.Id, email: v.CreatedBy?.Email, name: v.CreatedBy?.Name, company: v.CreatedBy?.Contact?.Account?.Name ?? null, at: v.CreatedDate });
    }
  }
  return [...ideas.values()];
}
