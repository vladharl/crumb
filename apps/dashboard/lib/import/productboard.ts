// Productboard → Crumb, read through Productboard's public REST API (v1) with
// an API token the admin pastes once (never stored).
//
//   Productboard               Crumb
//   product / component   →    product area (theme / area on the Map)
//   feature               →    initiative, with its status
//   note (insight)        →    request, under its company's account and user,
//                               linked to the note's first feature
//   company               →    account (by name; domain kept for the user)
//   portal votes          →    portal notes are notes, so each vote is a request
//
// The planner is pure, so the mapping is unit-tested without the API. A dry
// run returns the plan's counts and a sample; the real run writes it. Notes
// already imported (same Productboard URL as an item's source URL) are skipped,
// so running it twice adds only what is new.
// ponytail: v1 field names (data[], links.next, pageCursor) as Productboard's
// v1 reference and common integrations describe them; untested against a live
// workspace. Unknown shapes are skipped, never guessed.

import type { VendorStatus } from "@crumb/ui";
import { mapStatus } from "./requests";

const API = "https://api.productboard.com";
const MAX_PAGES = 200;

type Ref = { id?: string } | null | undefined;
export type PbNote = {
  id: string;
  title?: string | null;
  content?: string | null;
  displayUrl?: string | null;
  state?: string | null;
  company?: Ref;
  user?: (Ref & { email?: string | null; name?: string | null }) | null;
  createdBy?: { email?: string | null; name?: string | null } | null;
  features?: Array<{ id?: string; importance?: string | null }> | null;
  tags?: string[] | null;
  source?: { origin?: string | null } | null;
  createdAt?: string | null;
};
export type PbFeature = {
  id: string;
  name?: string | null;
  description?: string | null;
  archived?: boolean | null;
  status?: { name?: string | null } | null;
  parent?: { feature?: Ref; component?: Ref; product?: Ref } | null;
};
export type PbCompany = { id: string; name?: string | null; domain?: string | null };
export type PbUser = { id: string; email?: string | null; name?: string | null; company?: Ref };
export type PbHierarchy = { id: string; name?: string | null; parent?: { component?: Ref; product?: Ref } | null };

export type PbExport = {
  notes: PbNote[];
  features: PbFeature[];
  companies: PbCompany[];
  users: PbUser[];
  products: PbHierarchy[];
  components: PbHierarchy[];
};

// ─── fetch ───────────────────────────────────────────────────

export class ProductboardAuthError extends Error {}

async function pages<T>(token: string, path: string): Promise<T[]> {
  const out: T[] = [];
  let url: string | null = `${API}${path}`;
  for (let i = 0; url && i < MAX_PAGES; i++) {
    const resp: Response = await fetch(url, {
      headers: { authorization: `Bearer ${token}`, "x-version": "1", accept: "application/json" },
    });
    if (resp.status === 401 || resp.status === 403) throw new ProductboardAuthError("productboard_auth");
    if (!resp.ok) throw new Error(`productboard_${path}_${resp.status}`);
    const body = (await resp.json()) as { data?: T[]; links?: { next?: string | null }; pageCursor?: string | null };
    out.push(...(body.data ?? []));
    // Notes page by cursor, the rest by links.next.
    if (body.links?.next) url = body.links.next.startsWith("http") ? body.links.next : `${API}${body.links.next}`;
    else if (body.pageCursor) url = `${API}${path}${path.includes("?") ? "&" : "?"}pageCursor=${encodeURIComponent(body.pageCursor)}`;
    else url = null;
    if (url && !url.startsWith(`${API}/`)) url = null; // never follow off Productboard's host
  }
  return out;
}

export async function fetchProductboard(token: string): Promise<PbExport> {
  const [notes, features, companies, users, products, components] = await Promise.all([
    pages<PbNote>(token, "/notes?pageLimit=100"),
    pages<PbFeature>(token, "/features"),
    pages<PbCompany>(token, "/companies"),
    pages<PbUser>(token, "/users").catch(() => [] as PbUser[]), // older plans: no users endpoint
    pages<PbHierarchy>(token, "/products"),
    pages<PbHierarchy>(token, "/components"),
  ]);
  return { notes, features, companies, users, products, components };
}

// ─── plan ────────────────────────────────────────────────────

export type PlannedRequest = {
  noteId: string;
  title: string;
  body: string;
  email: string;
  author: string;
  company: string;
  featureId: string | null;
  status: VendorStatus;
  url: string | null;
  createdAt: string | null;
  /** A product area of its own. Unset: the initiative's. */
  areaKey?: string | null;
  /** Default idea. */
  type?: "bug" | "idea" | "question";
  /** Names the record in the tool it came from (lib/import/assistant). Kept with the request, so the same one never comes in twice. */
  record?: { tool: string; key: string };
};
export type PlannedInitiative = { featureId: string; name: string; description: string; status: "open" | "in_progress" | "shipped" | "parked"; areaKey: string | null };
export type PlannedArea = { key: string; name: string; parentKey: string | null };
export type ImportPlan = {
  areas: PlannedArea[];
  initiatives: PlannedInitiative[];
  requests: PlannedRequest[];
  accounts: string[];
  skipped: { noTitle: number; archived: number };
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Note content is HTML. Keep paragraphs and list items as lines.
export function htmlToText(html: string): string {
  return html
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function initiativeStatus(name: string | null | undefined): PlannedInitiative["status"] {
  const s = mapStatus(name ?? "");
  if (s === "shipped") return "shipped";
  if (s === "progress") return "in_progress";
  if (s === "declined") return "parked";
  return "open";
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "company";

export function planImport(x: PbExport): ImportPlan {
  const companies = new Map(x.companies.map(c => [c.id, c]));
  const users = new Map(x.users.map(u => [u.id, u]));
  const features = new Map(x.features.map(f => [f.id, f]));
  const byDomain = new Map(x.companies.filter(c => c.domain).map(c => [c.domain!.trim().toLowerCase().replace(/^www\./, ""), c]));

  // Products are themes, components areas under them (nested components flatten
  // to their product, as the Map holds two levels).
  const areas: PlannedArea[] = [];
  for (const p of x.products) if (p.name?.trim()) areas.push({ key: `p:${p.id}`, name: p.name.trim().slice(0, 80), parentKey: null });
  const productOf = (c: PbHierarchy | undefined, seen = new Set<string>()): string | null => {
    if (!c || seen.has(c.id)) return null;
    seen.add(c.id);
    if (c.parent?.product?.id) return c.parent.product.id;
    return productOf(x.components.find(k => k.id === c.parent?.component?.id), seen);
  };
  for (const c of x.components) {
    if (!c.name?.trim()) continue;
    const pid = productOf(c);
    areas.push({ key: `c:${c.id}`, name: c.name.trim().slice(0, 80), parentKey: pid && x.products.some(p => p.id === pid) ? `p:${pid}` : null });
  }

  // A subfeature counts toward its parent feature's initiative.
  const rootFeature = (id: string, seen = new Set<string>()): PbFeature | undefined => {
    const f = features.get(id);
    if (!f || seen.has(id)) return f;
    seen.add(id);
    const up = f.parent?.feature?.id;
    return up && features.has(up) ? rootFeature(up, seen) : f;
  };

  const requests: PlannedRequest[] = [];
  const usedFeatures = new Set<string>();
  const accountNames = new Set<string>();
  let noTitle = 0, archived = 0;
  for (const n of x.notes) {
    if (n.state === "archived") { archived++; continue; }
    const body = htmlToText(n.content ?? "");
    const title = (n.title?.trim() || body.split("\n").find(l => l.trim())?.trim() || "").slice(0, 300);
    if (!title) { noTitle++; continue; }
    const person = n.user?.id ? users.get(n.user.id) : undefined;
    const domainOf = (e: string | null | undefined) => (e ?? "").trim().toLowerCase().split("@")[1];
    const company = n.company?.id ? companies.get(n.company.id)
      // No company on the note: use the company whose domain matches the person's email.
      : byDomain.get(domainOf(n.user?.email || person?.email) ?? "");
    const companyName = (company?.name?.trim() || "").slice(0, 200);
    const rawEmail = (n.user?.email || person?.email || "").trim().toLowerCase();
    const email = EMAIL_RE.test(rawEmail)
      ? rawEmail
      // No person on the note: one stand-in contact per company, never emailed.
      : `productboard+${slug(companyName || "unknown")}@import.invalid`;
    const accountName = companyName || (EMAIL_RE.test(rawEmail) ? rawEmail.split("@")[1]! : "Productboard import");
    accountNames.add(accountName);
    const root = n.features?.map(f => (f.id ? rootFeature(f.id) : undefined)).find(Boolean);
    if (root) usedFeatures.add(root.id);
    const tags = (n.tags ?? []).filter(Boolean);
    requests.push({
      noteId: n.id,
      title,
      body: [body, tags.length ? `Tags: ${tags.join(", ")}` : "", n.source?.origin === "portal" ? "Voted on the Productboard portal." : ""]
        .filter(Boolean).join("\n\n").slice(0, 20_000),
      email,
      author: (n.user?.name || person?.name || "").trim().slice(0, 200),
      company: accountName,
      featureId: root?.id ?? null,
      status: root ? mapStatus(root.status?.name ?? "") : "open",
      url: n.displayUrl && /^https:\/\//.test(n.displayUrl) ? n.displayUrl : null,
      createdAt: n.createdAt ?? null,
    });
  }

  const initiatives: PlannedInitiative[] = [];
  for (const f of x.features) {
    if (!usedFeatures.has(f.id) || !f.name?.trim()) continue;
    if (f.archived) continue;
    const areaKey = f.parent?.component?.id ? `c:${f.parent.component.id}` : f.parent?.product?.id ? `p:${f.parent.product.id}` : null;
    initiatives.push({
      featureId: f.id,
      name: f.name.trim().slice(0, 200),
      description: htmlToText(f.description ?? "").slice(0, 5000),
      status: initiativeStatus(f.status?.name),
      areaKey: areaKey && areas.some(a => a.key === areaKey) ? areaKey : null,
    });
  }
  // A request whose feature was archived or nameless keeps no initiative.
  const live = new Set(initiatives.map(i => i.featureId));
  for (const r of requests) if (r.featureId && !live.has(r.featureId)) r.featureId = null;

  return { areas, initiatives, requests, accounts: [...accountNames], skipped: { noTitle, archived } };
}
