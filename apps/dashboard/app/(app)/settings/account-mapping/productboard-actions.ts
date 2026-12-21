"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/auth";
import { previewPlan, writeImportPlan } from "@/lib/import/write-plan";
import { fetchProductboard, planImport, ProductboardAuthError, type ImportPlan } from "@/lib/import/productboard";
import { log } from "@/lib/log";
import { can } from "@/lib/permissions";
import { permsFor } from "@/lib/permissions-db";

// Import from Productboard (Settings, Accounts, Import from Productboard). The
// token is used for this call only and never stored. Preview runs the whole
// plan and writes nothing; Import writes it.

export type PreviewResult =
  | { ok: true; counts: { requests: number; newRequests: number; initiatives: number; areas: number; accounts: number; skipped: number };
      sample: Array<{ title: string; company: string; initiative: string | null }> }
  | { ok: false; error: string };
export type ImportResult =
  | { ok: true; created: number; initiatives: number; areas: number; accountsCreated: number; skipped: number }
  | { ok: false; error: string };

const MAX_REQUESTS = 5000;

async function load(token: string): Promise<{ plan: ImportPlan } | { error: string }> {
  const t = token.trim();
  if (!t || t.length > 4000 || /\s/.test(t)) return { error: "Paste a Productboard API token (Productboard, Workspace settings, Integrations, Public API)." };
  try {
    return { plan: planImport(await fetchProductboard(t)) };
  } catch (err) {
    if (err instanceof ProductboardAuthError) return { error: "Productboard didn't accept that token. Check it is a Public API token for this workspace." };
    log.warn("productboard fetch failed", { scope: "crumb/productboard", err });
    return { error: "Productboard didn't answer. Try again in a minute." };
  }
}

async function gate() {
  const { workspace, user } = await requireSession();
  if (user.role !== "admin" && user.role !== "pm") return null;
  if (!can(await permsFor(user), "accounts.import")) return null;
  return workspace;
}

export async function previewProductboard(token: string): Promise<PreviewResult> {
  const ws = await gate();
  if (!ws) return { ok: false, error: "Your role cannot import from Productboard." };
  const r = await load(token);
  if ("error" in r) return { ok: false, error: r.error };
  const { plan } = r;
  return { ok: true, ...(await previewPlan(ws, plan, "productboard")) };
}

export async function importProductboard(token: string): Promise<ImportResult> {
  const ws = await gate();
  if (!ws) return { ok: false, error: "Your role cannot import from Productboard." };
  const r = await load(token);
  if ("error" in r) return { ok: false, error: r.error };
  const { plan } = r;
  if (plan.requests.length > MAX_REQUESTS) return { ok: false, error: `Productboard has ${plan.requests.length} notes; this import takes up to ${MAX_REQUESTS}. Archive old notes first, or ask us to raise it.` };

  const w = await writeImportPlan(ws, plan, { source: "productboard", label: "Productboard" });
  revalidatePath("/inbox");
  revalidatePath("/initiatives");
  revalidatePath("/areas");
  revalidatePath("/settings/account-mapping");
  return { ok: true, ...w };
}
