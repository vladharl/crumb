import "server-only";
import { isCloud } from "@/lib/tier";
import { log } from "@/lib/log";
import { aistackChat, aistackConfigured, NO_EM_DASH_RULE } from "@/lib/ai/aistack";
import { parseJsonLine } from "@/lib/ai/run";
import { scanSystemPrompt } from "@/lib/product-map-prompt";
import { normalize, cleanName, type DraftTheme } from "@/lib/product-map-parse";
import { newGuard } from "@/lib/ai/guard";

// Crumb AI for the product map (Cloud only). Two calls:
//   scanRepoMap: a condensed repo listing + README → themes and areas.
//   placeRequests: request titles + the map → the area each request is about.
// Both return null when AI is off, so callers fall back to the manual paths.

export function productMapAiConfigured(): boolean {
  return isCloud() && aistackConfigured();
}

export type ScanInput = { repo: string; productName: string; readme: string | null; listing: string };

export async function scanRepoMap(input: ScanInput): Promise<{ themes: DraftTheme[]; warnings: string[] } | null> {
  if (!productMapAiConfigured()) return null;
  const g = newGuard();
  const prompt = [
    scanSystemPrompt(),
    NO_EM_DASH_RULE,
    g.rule,
    "",
    `Product: ${input.productName}`,
    `Repository: ${input.repo}`,
    input.readme ? `\nREADME (start):\n${g.data(input.readme, 4000)}` : "",
    `\nRepository listing:\n${g.data(input.listing)}`,
  ].join("\n");
  // A full map with evidence ran to ~1,750 tokens on qwen3.5:9b, so 1,800 risked a cut-off JSON.
  const text = await aistackChat(prompt, { maxTokens: 3000, temperature: 0.2, scope: "crumb/ai/product-map-scan", guard: g });
  const parsed = parseJsonLine<{ themes?: unknown }>(text);
  if (!parsed || !Array.isArray(parsed.themes)) {
    log.error("product map scan parse failed", { scope: "crumb/ai/product-map-scan" });
    return null;
  }
  const raw = (parsed.themes as Array<Record<string, unknown>>).map((t) => ({
    name: cleanName(String(t.name ?? "")),
    children: (Array.isArray(t.areas) ? t.areas : []).map((a: Record<string, unknown>) => ({
      name: cleanName(String(a?.name ?? "")),
      evidence: Array.isArray(a?.evidence) ? (a.evidence as unknown[]).filter((e): e is string => typeof e === "string").slice(0, 3) : undefined,
      children: [],
    })),
  }));
  // Keep only evidence the listing really holds, so a made-up path never reaches the UI.
  for (const t of raw) for (const a of t.children) a.evidence = a.evidence?.filter((p) => input.listing.includes(p));
  const r = normalize(raw, "json", false);
  return { themes: r.themes, warnings: r.warnings };
}

export type PlaceRequest = { id: string; title: string; summary: string | null };
export type PlaceArea = { id: string; path: string };

/** Returns request id → area id for the requests the model could place. */
export async function placeRequests(reqs: PlaceRequest[], areas: PlaceArea[]): Promise<Map<string, string> | null> {
  if (!productMapAiConfigured() || !reqs.length || !areas.length) return null;
  const g = newGuard();
  const prompt = [
    "Sort customer requests into the product area each one is about.",
    g.rule,
    "Pick the single best area by its id. Use null when no area fits.",
    'Reply with one JSON object and nothing else: {"r1":"a3","r2":null}',
    "",
    // Ids, not bare numbers: with "1. Mail, 2. Meet…" qwen3.5:9b put 3 of 4
    // Meet requests on the next area; "a2: …" ids fixed that (24 → 26 of 28).
    "Areas:",
    ...areas.map((a, i) => `a${i + 1}: ${a.path}`),
    "",
    "Requests:",
    ...reqs.map((r, i) => `r${i + 1}: ${g.data(`${r.title.slice(0, 160)}${r.summary ? ` (${r.summary.slice(0, 160)})` : ""}`)}`),
  ].join("\n");
  const text = await aistackChat(prompt, { maxTokens: 40 + reqs.length * 12, temperature: 0, scope: "crumb/ai/product-map-place", guard: g });
  const parsed = parseJsonLine<Record<string, unknown>>(text);
  if (!parsed) return null;
  const out = new Map<string, string>();
  reqs.forEach((r, i) => {
    const v = parsed[`r${i + 1}`];
    const n = Number(typeof v === "string" ? v.replace(/^a/i, "") : v);
    if (Number.isInteger(n) && n >= 1 && n <= areas.length) out.set(r.id, areas[n - 1]!.id);
  });
  return out;
}
