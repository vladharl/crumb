import "server-only";
import { vendorFetch } from "@/lib/integrations/feedback/types";
import { POSTHOG_HOSTS, asEmail, type Region, type RemoteCohort } from "./types";

// PostHog cohorts, with a personal API key (scopes cohort:read, person:read).
//   GET /api/projects/:project_id/cohorts/              (count, next, results)
//   GET /api/projects/:project_id/cohorts/:id/persons/  (next, results)
//   https://posthog.com/docs/api/cohorts
// A person's email is PostHog's `email` person property; an identified
// distinct id that is an email counts too.

const PAGE = 500;
const MAX_PAGES = 400; // 200,000 people

export type PostHogAuth = { region: Region; projectId: string; key: string };

const base = (a: PostHogAuth) => `${POSTHOG_HOSTS[a.region]}/api/projects/${encodeURIComponent(a.projectId)}`;
const headers = (a: PostHogAuth) => ({ authorization: `Bearer ${a.key}`, accept: "application/json" });

// `next` must stay on the same host: it is followed with the key.
function nextUrl(a: PostHogAuth, next: unknown): string | null {
  if (typeof next !== "string" || !next) return null;
  try {
    const u = new URL(next);
    return u.origin === POSTHOG_HOSTS[a.region] ? u.toString() : null;
  } catch { return null; }
}

export async function listPostHogCohorts(a: PostHogAuth): Promise<RemoteCohort[]> {
  const out: RemoteCohort[] = [];
  let url: string | null = `${base(a)}/cohorts/?limit=200`;
  for (let i = 0; url && i < 50; i++) {
    const body = (await (await vendorFetch(url, { headers: headers(a) })).json()) as {
      next?: string | null; results?: Array<{ id?: number | string; name?: string | null; count?: number | null; deleted?: boolean }>;
    };
    for (const c of body.results ?? []) {
      if (c.id == null || c.deleted) continue;
      out.push({ id: String(c.id), name: (c.name || `Cohort ${c.id}`).slice(0, 200), size: typeof c.count === "number" ? c.count : null });
    }
    url = nextUrl(a, body.next);
  }
  return out;
}

type Person = { properties?: Record<string, unknown> | null; distinct_ids?: unknown[] | null };

export function personEmail(p: Person): string | null {
  const fromProps = asEmail(p.properties?.email) ?? asEmail(p.properties?.$email);
  if (fromProps) return fromProps;
  for (const d of p.distinct_ids ?? []) {
    const e = asEmail(d);
    if (e) return e;
  }
  return null;
}

// Every member's email, and how many people the cohort has.
export async function postHogCohortEmails(a: PostHogAuth, cohortId: string): Promise<{ emails: Set<string>; size: number }> {
  const emails = new Set<string>();
  let size = 0;
  let url: string | null = `${base(a)}/cohorts/${encodeURIComponent(cohortId)}/persons/?format=json&limit=${PAGE}`;
  for (let i = 0; url && i < MAX_PAGES; i++) {
    const body = (await (await vendorFetch(url, { headers: headers(a) })).json()) as { next?: string | null; results?: Person[] };
    for (const p of body.results ?? []) {
      size++;
      const e = personEmail(p);
      if (e) emails.add(e);
    }
    url = nextUrl(a, body.next);
  }
  return { emails, size };
}
