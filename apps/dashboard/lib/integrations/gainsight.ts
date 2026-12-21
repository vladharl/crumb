import "server-only";
import type { AccountSuccess, SuccessConfig } from "@crumb/db";
import { open } from "@/lib/crypto-at-rest";

// Gainsight NXT, with a tenant access key (Administration > Connectors >
// Gainsight API). Two calls:
//   Company query:  POST <tenant>/v1/data/objects/query/Company
//     https://support.gainsight.com/Gainsight_NXT/API_and_Developer_Docs/Company_API/Company_API_Documentation
//   Timeline write: POST <tenant>/v1/ant/es/activity
//     https://support.gainsight.com/Gainsight_NXT/API_and_Developer_Docs/Timeline_API/Timeline_APIs
// Health, renewal and risk live in fields whose API names differ per tenant,
// so the admin names them on the card.

export type GsConfig = NonNullable<SuccessConfig["gainsight"]>;

export class GainsightAuthError extends Error {}

// "https://acme.gainsightcloud.com/v1/ui/home" → "https://acme.gainsightcloud.com".
// Only Gainsight hosts get the key.
export function cleanGainsightUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let u: URL;
  try { u = new URL(raw.trim().includes("://") ? raw.trim() : `https://${raw.trim()}`); } catch { return null; }
  const host = u.hostname.toLowerCase();
  const ok = ["gainsightcloud.com", "gainsight.com"].some(a => host.endsWith(`.${a}`));
  if (u.protocol !== "https:" || u.port || !ok) return null;
  return `https://${host}`;
}

// A field API name as Gainsight writes it: Name, Renewal_Date__gc, ...
const FIELD = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;
export const validField = (s: unknown): s is string => typeof s === "string" && FIELD.test(s);

// Outside production, CRUMB_SUCCESS_TEST_ORIGIN points every call at a local
// stand-in.
function base(cfg: Pick<GsConfig, "baseUrl">): string {
  const t = process.env.NODE_ENV !== "production" ? process.env.CRUMB_SUCCESS_TEST_ORIGIN?.trim() : "";
  return t ? `${t}/gainsight` : cfg.baseUrl;
}

async function call<T>(cfg: GsConfig, path: string, body: unknown): Promise<T> {
  const r = await fetch(`${base(cfg)}${path}`, {
    method: "POST",
    headers: { accesskey: open(cfg.key), "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
  if (r.status === 401 || r.status === 403) throw new GainsightAuthError(`HTTP ${r.status}`);
  if (!r.ok) throw new Error(`Gainsight ${path}: HTTP ${r.status}`);
  return (await r.json()) as T;
}

export type GsCompany = Record<string, unknown> & { Gsid?: string; Name?: string };

const PAGE = 500;

// Every company, paged. Docs show `data` as the record list; some tenants
// wrap it as data.records, so both are read.
export async function listCompanies(cfg: GsConfig, max = 200_000): Promise<GsCompany[]> {
  const select = [...new Set(["Gsid", "Name", cfg.healthField, cfg.renewalField, cfg.riskField].filter(validField))];
  const out: GsCompany[] = [];
  const limit = Math.min(PAGE, max);
  for (let offset = 0; offset < max; offset += limit) {
    const res = await call<{ result?: boolean; data?: GsCompany[] | { records?: GsCompany[] } }>(
      cfg, "/v1/data/objects/query/Company", { select, limit, offset },
    );
    const rows = Array.isArray(res.data) ? res.data : res.data?.records ?? [];
    out.push(...rows);
    if (rows.length < limit) break;
  }
  return out;
}

// Field names Gainsight's standard Company object uses. Tenants often keep
// health and risk elsewhere; the card lets the admin change them.
export const GS_DEFAULT_FIELDS = { healthField: "CurScoreId", renewalField: "RenewalDate", riskField: "Status" } as const;

// Gainsight lookups come back as objects ({ Name: "At risk" }) or plain values.
function label(v: unknown): string | null {
  if (v == null || v === "") return null;
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    const s = o.Name ?? o.name ?? o.label ?? o.value;
    return s == null ? null : String(s);
  }
  return String(v);
}

// Pure: one company row → what the account page shows.
export function companyToSuccess(cfg: Pick<GsConfig, "healthField" | "renewalField" | "riskField">, c: GsCompany, now = new Date()): NonNullable<AccountSuccess["gainsight"]> {
  const rawHealth = c[cfg.healthField];
  const healthLabel = label(rawHealth);
  const n = typeof rawHealth === "number" ? rawHealth : healthLabel != null && /^\d+(\.\d+)?$/.test(healthLabel) ? Number(healthLabel) : null;
  const renewalRaw = label(c[cfg.renewalField]);
  const renewalMs = renewalRaw ? Date.parse(renewalRaw) : NaN;
  return {
    companyId: String(c.Gsid ?? ""),
    health: n != null && n >= 0 && n <= 100 ? Math.round(n) : null,
    healthLabel,
    renewal: Number.isFinite(renewalMs) ? new Date(renewalMs).toISOString().slice(0, 10) : null,
    risk: label(c[cfg.riskField]),
    syncedAt: now.toISOString(),
  };
}

export type TimelineEntry = { externalId: string; companyId: string; subject: string; notes: string; at: Date };

// One Timeline activity per company. ExternalId makes a retry land on the
// same activity. Failures come back per record in data.failures.
export async function postTimeline(cfg: GsConfig, entries: TimelineEntry[]): Promise<{ ok: number; failed: number }> {
  if (!entries.length || !cfg.activityType || !cfg.author) return { ok: 0, failed: 0 };
  const res = await call<{ data?: { success?: Record<string, unknown>; failures?: Record<string, unknown> } }>(
    cfg, "/v1/ant/es/activity", {
      records: entries.map(e => ({
        ContextName: "Company",
        TypeName: cfg.activityType,
        ExternalId: e.externalId,
        Subject: e.subject.slice(0, 255),
        Notes: e.notes,
        ActivityDate: e.at.getTime(),
        Author: cfg.author,
        GsCompanyId: e.companyId,
      })),
      lookups: {
        AuthorId: { fields: { Author: "Email" }, lookupField: "Gsid", objectName: "User", multiMatchOption: "FIRSTMATCH", onNoMatch: "ERROR" },
      },
    },
  );
  return {
    ok: Object.keys(res.data?.success ?? {}).length,
    failed: Object.keys(res.data?.failures ?? {}).length,
  };
}
