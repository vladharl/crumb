import "server-only";
import { fetchWithRetry } from "../crm/types";

// Reads ARR from the workspace's own Stripe account with a key the admin
// pasted. Read-only: GET /v1/subscriptions only, so a restricted key with
// Subscriptions: Read and Customers: Read is enough.
//   https://docs.stripe.com/api/subscriptions/list
//   https://docs.stripe.com/keys  (rk_ = restricted, sk_ = full access)
//
// ARR per customer = the sum over its active and past-due subscriptions of
// each item's unit amount × quantity, annualized from its billing interval.
// Not counted: trials (nothing billed yet), metered and tiered prices (no
// fixed amount), discounts, and tax. Amounts stay in the subscription's
// currency; there is no FX conversion.

const API = "https://api.stripe.com/v1";
// Subscriptions still billed. Trialing, paused, canceled and incomplete are not ARR.
const BILLED_STATUSES = ["active", "past_due"] as const;
const PAGE = 100;
// Stripe amounts are in the currency's smallest unit; these have no minor unit
// (https://docs.stripe.com/currencies#zero-decimal). ISK and UGX are left out
// on purpose: the API still writes them with two decimals.
const ZERO_DECIMAL = new Set(["bif", "clp", "djf", "gnf", "jpy", "kmf", "krw", "mga", "pyg", "rwf", "vnd", "vuv", "xaf", "xof", "xpf"]);

export class StripeKeyError extends Error {
  // auth: Stripe refused the key. permission: the key can't read subscriptions.
  constructor(readonly reason: "auth" | "permission") {
    super(`stripe_key_${reason}`);
    this.name = "StripeKeyError";
  }
}

type StripeCustomer = { id: string; name?: string | null; email?: string | null; deleted?: boolean };
type StripeItem = {
  quantity?: number | null;
  price?: {
    unit_amount?: number | null;
    unit_amount_decimal?: string | null;
    currency?: string | null;
    billing_scheme?: string | null;
    recurring?: { interval?: string | null; interval_count?: number | null; usage_type?: string | null } | null;
  } | null;
};
export type StripeSubscription = {
  id: string;
  status: string;
  currency?: string | null;
  customer: string | StripeCustomer;
  items?: { data?: StripeItem[] } | null;
};

export type StripeCustomerArr = {
  externalId: string;
  name: string | null;
  email: string | null;
  arrCents: number;
  currency: string | null;
};

const PER_YEAR: Record<string, number> = { day: 365, week: 52, month: 12, year: 1 };

// One subscription item's yearly amount in cents of the major unit (yen are
// ×100 so every currency counts the same way). 0 when it has no fixed price.
export function itemAnnualCents(item: StripeItem): number {
  const p = item.price;
  const r = p?.recurring;
  if (!p || !r || r.usage_type === "metered" || p.billing_scheme === "tiered") return 0;
  const unit = p.unit_amount_decimal != null ? Number(p.unit_amount_decimal) : p.unit_amount ?? 0;
  const perYear = PER_YEAR[r.interval ?? ""];
  const every = r.interval_count && r.interval_count > 0 ? r.interval_count : 1;
  if (!Number.isFinite(unit) || unit <= 0 || !perYear) return 0;
  const minor = ZERO_DECIMAL.has((p.currency ?? "").toLowerCase()) ? 100 : 1;
  return Math.round((unit * minor * (item.quantity ?? 1) * perYear) / every);
}

export function subscriptionAnnualCents(sub: StripeSubscription): number {
  if (!(BILLED_STATUSES as readonly string[]).includes(sub.status)) return 0;
  return (sub.items?.data ?? []).reduce((n, i) => n + itemAnnualCents(i), 0);
}

// Folds subscriptions into one row per customer.
export function arrByCustomer(subs: StripeSubscription[]): StripeCustomerArr[] {
  const out = new Map<string, StripeCustomerArr>();
  for (const s of subs) {
    const c = typeof s.customer === "string" ? { id: s.customer } as StripeCustomer : s.customer;
    if (!c?.id || c.deleted) continue;
    const row = out.get(c.id) ?? { externalId: c.id, name: c.name ?? null, email: c.email ?? null, arrCents: 0, currency: s.currency ?? null };
    row.arrCents += subscriptionAnnualCents(s);
    out.set(c.id, row);
  }
  return [...out.values()];
}

async function stripeGet(key: string, path: string, params: URLSearchParams): Promise<Response> {
  const resp = await fetchWithRetry(`${API}${path}?${params.toString()}`, {
    headers: { authorization: `Bearer ${key}` },
  });
  if (resp.status === 401) throw new StripeKeyError("auth");
  if (resp.status === 403) throw new StripeKeyError("permission");
  if (!resp.ok) throw new Error(`stripe_http_${resp.status}`);
  return resp;
}

// A cheap call that proves the key can read subscriptions. Throws
// StripeKeyError when it can't.
export async function checkStripeKey(key: string): Promise<{ live: boolean }> {
  await stripeGet(key, "/subscriptions", new URLSearchParams({ limit: "1" }));
  return { live: !/_test_/.test(key) };
}

// Every billed subscription, with its customer expanded. A page that still
// fails after one retry throws, so a sync can't pass a half list for a full one.
export async function listBilledSubscriptions(key: string): Promise<StripeSubscription[]> {
  const all: StripeSubscription[] = [];
  for (const status of BILLED_STATUSES) {
    let after: string | null = null;
    for (let guard = 0; guard < 10_000; guard++) {
      const params = new URLSearchParams({ status, limit: String(PAGE) });
      params.append("expand[]", "data.customer");
      if (after) params.set("starting_after", after);
      const body = (await (await stripeGet(key, "/subscriptions", params)).json()) as { data?: StripeSubscription[]; has_more?: boolean };
      const data = body.data ?? [];
      all.push(...data);
      if (!body.has_more || data.length === 0) break;
      after = data[data.length - 1]!.id;
    }
  }
  return all;
}

// What the settings card shows for a key: its mode and last four characters.
export function describeKey(key: string): string {
  const mode = /_live_/.test(key) ? "live" : /_test_/.test(key) ? "test" : "";
  return `${mode ? `${mode} key` : "key"} ending ${key.slice(-4)}`;
}
