import "server-only";
import { randomBytes } from "node:crypto";
import { promises as dns } from "node:dns";
import { and, eq } from "drizzle-orm";
import { db, workspaces } from "@crumb/db";
import { readPortal } from "@/lib/portal/config";
import { log } from "@/lib/log";

// A workspace's own hostname for its public pages (feedback.acme.com).
//
// Flow: an admin saves the domain (status "pending", a random token). They
// add two DNS records: a CNAME to dnsTarget() and a TXT record at
// _crumb.<domain> holding "crumb-verify=<token>". "Check now" (and each
// visit to the settings card while pending) reads the TXT record and, when
// Cloudflare for SaaS is set up (CLOUDFLARE_SAAS_API_TOKEN and
// CLOUDFLARE_SAAS_ZONE_ID), the Cloudflare custom hostname and its TLS
// certificate. All passing: status "active", and middleware.ts starts
// serving the public pages on that host.
//
// Without Cloudflare (self-host), the operator's own proxy must route the
// host to Crumb and serve TLS for it; Crumb checks the TXT record only.

export type DomainStatus = "pending" | "active";

export type DnsRecord = { type: "CNAME" | "TXT"; name: string; value: string; ok?: boolean };

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

function appHost(): string | null {
  const url = process.env.CRUMB_APP_URL?.trim();
  if (!url) return null;
  try { return new URL(url).hostname.toLowerCase(); } catch { return null; }
}

// "https://Feedback.Acme.com/ideas" -> "feedback.acme.com". null when it
// isn't a hostname a customer could own: no dot, an IP address, a bad label,
// localhost, or Crumb's own app host (or a name under it).
export function normalizeDomain(input: string): string | null {
  let s = input.trim().toLowerCase();
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  s = s.split(/[/?#]/)[0] ?? "";
  s = s.replace(/:\d+$/, "").replace(/\.$/, "");
  if (!s || s.length > 253) return null;
  const labels = s.split(".");
  if (labels.length < 2) return null;
  if (!labels.every((l) => LABEL.test(l))) return null;
  if (/^\d+$/.test(labels[labels.length - 1]!)) return null; // IPv4
  if (s === "localhost" || s.endsWith(".localhost")) return null;
  const app = appHost();
  if (app && (s === app || s.endsWith(`.${app}`))) return null;
  return s;
}

// Where the customer's CNAME points. On Cloud this is the Cloudflare for SaaS
// CNAME target; otherwise the app's own host.
export function dnsTarget(): string | null {
  return process.env.CRUMB_CUSTOM_DOMAIN_TARGET?.trim().toLowerCase() || appHost();
}

export const txtName = (domain: string) => `_crumb.${domain}`;
export const txtValue = (token: string) => `crumb-verify=${token}`;
export const newToken = () => randomBytes(16).toString("hex");

export async function txtMatches(domain: string, token: string): Promise<boolean> {
  try {
    const rows = await dns.resolveTxt(txtName(domain));
    return rows.some((chunks) => chunks.join("").trim() === txtValue(token));
  } catch {
    return false; // NXDOMAIN, no record yet, or DNS down: all "not yet".
  }
}

// ── Cloudflare for SaaS ─────────────────────────────────────────────────
// https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/

type CfHostname = {
  id: string;
  status?: string;
  ssl?: { status?: string };
  ownership_verification?: { type?: string; name?: string; value?: string };
  verification_errors?: string[];
};

function cf(): { token: string; zone: string } | null {
  const token = process.env.CLOUDFLARE_SAAS_API_TOKEN?.trim();
  const zone = process.env.CLOUDFLARE_SAAS_ZONE_ID?.trim();
  return token && zone ? { token, zone } : null;
}

export const cloudflareReady = () => cf() !== null;

async function cfCall(method: string, path: string, body?: unknown): Promise<CfHostname | null> {
  const c = cf();
  if (!c) return null;
  const res = await fetch(`https://api.cloudflare.com/client/v4/zones/${c.zone}/custom_hostnames${path}`, {
    method,
    headers: { authorization: `Bearer ${c.token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => null)) as { success?: boolean; result?: CfHostname; errors?: { message?: string }[] } | null;
  if (!res.ok || !json?.success) {
    const msg = json?.errors?.map((e) => e.message).filter(Boolean).join("; ") || `HTTP ${res.status}`;
    throw new Error(`Cloudflare: ${msg}`);
  }
  return json.result ?? null;
}

export const cfCreate = (hostname: string) =>
  cfCall("POST", "", { hostname, ssl: { method: "http", type: "dv" } });
export const cfGet = (id: string) => cfCall("GET", `/${id}`);
export async function cfDelete(id: string): Promise<void> {
  try { await cfCall("DELETE", `/${id}`); } catch (e) { log.warn("custom domain: Cloudflare delete failed", { scope: "crumb/domain", error: String(e) }); }
}

// ── State ───────────────────────────────────────────────────────────────

type DomainRow = Pick<typeof workspaces.$inferSelect,
  "id" | "customDomain" | "customDomainStatus" | "customDomainToken" | "customDomainCfId" | "customDomainError" | "customDomainCheckedAt">;

export type DomainCheck = {
  status: DomainStatus;
  txt: boolean;
  cloudflare: { status: string; ssl: string; ownership: DnsRecord | null } | null;
  error: string | null;
};

// Runs every check for a saved domain and writes the result. Returns null
// when the workspace has no domain.
export async function checkDomain(ws: DomainRow, now = new Date()): Promise<DomainCheck | null> {
  const domain = ws.customDomain;
  const token = ws.customDomainToken;
  if (!domain || !token) return null;

  const txt = await txtMatches(domain, token);
  let cloudflare: DomainCheck["cloudflare"] = null;
  let error: string | null = null;
  let cfId = ws.customDomainCfId;
  if (cloudflareReady()) {
    try {
      const h = cfId ? await cfGet(cfId) : await cfCreate(domain);
      if (h) {
        cfId = h.id;
        const o = h.ownership_verification;
        cloudflare = {
          status: h.status ?? "pending",
          ssl: h.ssl?.status ?? "pending",
          ownership: o?.name && o.value && h.status !== "active" ? { type: "TXT", name: o.name, value: o.value } : null,
        };
        if (h.verification_errors?.length) error = h.verification_errors.join("; ");
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  const live = txt && (!cloudflareReady() || (cloudflare?.status === "active" && cloudflare.ssl === "active"));
  const status: DomainStatus = live ? "active" : "pending";

  await db.update(workspaces).set({
    customDomainStatus: status,
    customDomainCfId: cfId,
    customDomainError: error,
    customDomainCheckedAt: now,
  }).where(and(eq(workspaces.id, ws.id), eq(workspaces.customDomain, domain)));
  return { status, txt, cloudflare, error };
}

// The records the customer adds. ok marks the ones already found.
export function recordsFor(domain: string, token: string, check: DomainCheck | null): DnsRecord[] {
  const out: DnsRecord[] = [];
  const target = dnsTarget();
  if (target) out.push({ type: "CNAME", name: domain, value: target, ok: check ? check.status === "active" : undefined });
  out.push({ type: "TXT", name: txtName(domain), value: txtValue(token), ok: check?.txt });
  if (check?.cloudflare?.ownership) out.push({ ...check.cloudflare.ownership, ok: false });
  return out;
}

// ── Routing ─────────────────────────────────────────────────────────────

export type { HostRoute } from "@/lib/custom-domain-edge";
import type { HostRoute } from "@/lib/custom-domain-edge";

// host -> workspace slug and the page "/" opens, for middleware.ts. Only an
// active domain routes. home: the portal when it's on, else the roadmap when
// public pages are on, else nothing (the host 404s).
export async function routeForHost(host: string): Promise<HostRoute | null> {
  const name = host.toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  if (!name) return null;
  const [ws] = await db
    .select({ slug: workspaces.slug, portal: workspaces.portal, publicPagesEnabled: workspaces.publicPagesEnabled })
    .from(workspaces)
    .where(and(eq(workspaces.customDomain, name), eq(workspaces.customDomainStatus, "active")))
    .limit(1);
  if (!ws) return null;
  const home = readPortal(ws.portal).enabled ? "/ideas" : ws.publicPagesEnabled ? "/roadmap" : null;
  return { slug: ws.slug, home };
}

export { publicPageUrl } from "@/lib/custom-domain-edge";
