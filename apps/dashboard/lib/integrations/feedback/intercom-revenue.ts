import "server-only";
import { and, eq } from "drizzle-orm";
import { db, accounts, accountUsers, integrationConnections, type Workspace } from "@crumb/db";
import { open } from "@/lib/crypto-at-rest";
import { integrationsAllowed } from "@/lib/entitlements";
import { buildMatchIndex, matchAccount } from "@/lib/account-match";
import { writeArr } from "@/lib/arr-sources";
import { MAX_ARR_CENTS } from "../crm/types";
import { log } from "@/lib/log";
import { vendorFetch } from "./types";

// ARR from Intercom's company records, for a workspace that already connected
// Intercom for feedback. No new setup: the same access token reads companies.
// Each company's monthly_spend ("How much revenue the company generates for
// your business", Intercom's company model) × 12 becomes ARR for the account
// it matches by website domain or name. Ranked lowest of the ARR sources
// (lib/arr-sources.ts): a person, a CRM, Stripe or the widget token win.
//   https://developers.intercom.com/docs/references/rest-api/api.intercom.io/companies/scrolloverallcompanies

const API = "https://api.intercom.io";

export type IntercomCompany = { name?: string | null; website?: string | null; monthly_spend?: number | null };

// Intercom returns names HTML-escaped ("&amp;"): undo the common entities.
export function unescapeHtml(s: string | null | undefined): string {
  return (s ?? "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;|&#x27;/g, "'")
    .replace(/&amp;/g, "&");
}

// Every company, through the scroll API (no 10,000 cap). One scroll per app
// at a time: a run that meets another open scroll gives up until next hour.
export async function listIntercomCompanies(token: string): Promise<IntercomCompany[]> {
  const out: IntercomCompany[] = [];
  let scroll: string | null = null;
  for (let guard = 0; guard < 2000; guard++) {
    const url = new URL(`${API}/companies/scroll`);
    if (scroll) url.searchParams.set("scroll_param", scroll);
    const resp = await vendorFetch(url, {
      headers: { authorization: `Bearer ${token}`, accept: "application/json", "Intercom-Version": "2.11" },
    });
    const body = (await resp.json()) as { data?: IntercomCompany[] | null; scroll_param?: string | null };
    const data = body.data ?? [];
    if (data.length === 0 || !body.scroll_param) { out.push(...data); break; }
    out.push(...data);
    scroll = body.scroll_param;
  }
  return out;
}

// Pure: companies → ARR in cents per matched account. Two companies on one
// account add up.
export function intercomArrByAccount(
  companies: IntercomCompany[],
  index: ReturnType<typeof buildMatchIndex>,
): Map<string, number> {
  const sums = new Map<string, number>();
  for (const c of companies) {
    const monthly = typeof c.monthly_spend === "number" && Number.isFinite(c.monthly_spend) ? c.monthly_spend : 0;
    if (monthly <= 0) continue;
    const m = matchAccount(index, { name: unescapeHtml(c.name), website: c.website });
    if (!m) continue;
    sums.set(m.accountId, Math.min(MAX_ARR_CENTS, (sums.get(m.accountId) ?? 0) + Math.round(monthly * 12 * 100)));
  }
  return sums;
}

export type IntercomArrResult = { ok: true; companies: number; matched: number; changed: number } | { ok: false; error: string };

// Never rejects. Skips quietly when the workspace has no active Intercom
// connection or its plan has no integrations.
export async function syncIntercomArr(ws: Workspace): Promise<IntercomArrResult> {
  if (!integrationsAllowed(ws)) return { ok: false, error: "plan_required" };
  try {
    const [conn] = await db.select().from(integrationConnections).where(and(
      eq(integrationConnections.workspaceId, ws.id),
      eq(integrationConnections.provider, "intercom"),
      eq(integrationConnections.status, "active"),
    ));
    const token = conn?.accessToken ? open(conn.accessToken) : null;
    if (!token) return { ok: false, error: "not_connected" };
    const companies = await listIntercomCompanies(token);
    const [accountRows, people] = await Promise.all([
      db.select({ id: accounts.id, name: accounts.name }).from(accounts).where(eq(accounts.workspaceId, ws.id)),
      db.select({ accountId: accountUsers.accountId, email: accountUsers.email }).from(accountUsers).where(eq(accountUsers.workspaceId, ws.id)),
    ]);
    const values = intercomArrByAccount(companies, buildMatchIndex(accountRows, people));
    const changed = await writeArr(ws.id, "intercom", values, { clearMissing: true });
    log.info("intercom arr sync ran", { scope: "crumb/intercom", workspaceId: ws.id, companies: companies.length, matched: values.size, changed });
    return { ok: true, companies: companies.length, matched: values.size, changed };
  } catch (err) {
    log.warn("intercom arr sync failed", { scope: "crumb/intercom", workspaceId: ws.id, err });
    return { ok: false, error: "failed" };
  }
}
