"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/auth";
import { fetchAha, fetchCanny, fetchSalesforceIdeas, IDEA_TOOL_LABEL, IdeaToolAuthError, planIdeas, type IdeaTool } from "@/lib/import/ideas";
import type { ImportPlan } from "@/lib/import/productboard";
import { previewPlan, writeImportPlan } from "@/lib/import/write-plan";
import { sfClient } from "@/lib/integrations/crm/salesforce";
import { IntegrationAuthError } from "@/lib/integrations/revoke";
import { log } from "@/lib/log";
import { can } from "@/lib/permissions";
import { permsFor } from "@/lib/permissions-db";
import type { ImportResult, PreviewResult } from "./productboard-actions";

// Import from an ideas tool (Settings, Accounts, Import): Aha! and Canny with a
// key the admin pastes (used for this call only, never stored), Experience
// Cloud ideas through the workspace's Salesforce connection. Preview writes
// nothing; Import writes the same plan.

export type IdeaCreds = { key?: string; subdomain?: string };
const MAX_REQUESTS = 20_000;
const SOURCE: Record<IdeaTool, string> = { aha: "aha", canny: "canny", experience_cloud: "experience_cloud" };

async function gate() {
  const { workspace, user } = await requireSession();
  if (user.role !== "admin" && user.role !== "pm") return null;
  if (!can(await permsFor(user), "accounts.import")) return null;
  return workspace;
}

const KEY_HELP: Record<IdeaTool, string> = {
  aha: "Paste an Aha! API key (Aha!, Settings, Personal, Developer, API keys) and your Aha! subdomain.",
  canny: "Paste your Canny secret API key (Canny, Settings, API).",
  experience_cloud: "",
};

async function load(ws: Awaited<ReturnType<typeof gate>> & object, tool: IdeaTool, creds: IdeaCreds): Promise<{ plan: ImportPlan } | { error: string }> {
  const key = (creds.key ?? "").trim();
  const label = IDEA_TOOL_LABEL[tool];
  if (tool !== "experience_cloud" && (!key || key.length > 4000 || /\s/.test(key))) return { error: KEY_HELP[tool] };
  try {
    if (tool === "canny") return { plan: planIdeas(tool, await fetchCanny(key)) };
    if (tool === "aha") return { plan: planIdeas(tool, await fetchAha(creds.subdomain ?? "", key)) };
    const sf = sfClient(ws);
    if (!sf) return { error: "Connect Salesforce first (Settings, Integrations, Salesforce)." };
    return { plan: planIdeas(tool, await fetchSalesforceIdeas(sf)) };
  } catch (err) {
    if (err instanceof IdeaToolAuthError) {
      return { error: err.message === "aha_subdomain" ? "That isn't an Aha! subdomain. Use the part before .aha.io." : `${label} didn't accept that key.` };
    }
    if (err instanceof IntegrationAuthError) return { error: "Salesforce signed Crumb out. Reconnect it in Settings, Integrations." };
    if (tool === "experience_cloud" && /salesforce_get_failed: 400/.test(String(err))) return { error: "This Salesforce org has no Ideas, or Crumb's user can't read them." };
    log.warn("idea import fetch failed", { scope: `crumb/import-${tool}`, err });
    return { error: `${label} didn't answer. Try again in a minute.` };
  }
}

export async function previewIdeas(tool: IdeaTool, creds: IdeaCreds): Promise<PreviewResult> {
  const ws = await gate();
  if (!ws) return { ok: false, error: "Your role cannot import." };
  if (!(tool in SOURCE)) return { ok: false, error: "Pick a tool." };
  const r = await load(ws, tool, creds);
  if ("error" in r) return { ok: false, error: r.error };
  return { ok: true, ...(await previewPlan(ws, r.plan, SOURCE[tool])) };
}

export async function importIdeas(tool: IdeaTool, creds: IdeaCreds): Promise<ImportResult> {
  const ws = await gate();
  if (!ws) return { ok: false, error: "Your role cannot import." };
  if (!(tool in SOURCE)) return { ok: false, error: "Pick a tool." };
  const r = await load(ws, tool, creds);
  if ("error" in r) return { ok: false, error: r.error };
  if (r.plan.requests.length > MAX_REQUESTS) return { ok: false, error: `That is ${r.plan.requests.length} votes; this import takes up to ${MAX_REQUESTS}.` };
  const w = await writeImportPlan(ws, r.plan, { source: SOURCE[tool], label: IDEA_TOOL_LABEL[tool] });
  revalidatePath("/inbox");
  revalidatePath("/initiatives");
  revalidatePath("/areas");
  revalidatePath("/settings/account-mapping");
  return { ok: true, ...w };
}
