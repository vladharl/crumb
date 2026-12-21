import "server-only";
import { isCloud } from "@/lib/tier";
import { aistackChat, aistackConfigured, NO_EM_DASH_RULE } from "@/lib/ai/aistack";
import { parseJsonLine } from "@/lib/ai/run";
import type { AiSummaryBody } from "@crumb/db";
import { newGuard } from "@/lib/ai/guard";

// What customers asked about one account, initiative or product area, in a
// few points. Each point cites the request ids it rests on, and ids the model
// invents are dropped, so every citation opens a real request. Cloud-only;
// swapped for summarize.community.ts on self-host.

export function summarizeConfigured(): boolean {
  return isCloud() && aistackConfigured();
}

export type SummaryInput = {
  kind: "account" | "initiative" | "area";
  name: string;
  requests: Array<{ shortId: string; title: string; body: string; account?: string | null; status: string }>;
};

const KIND: Record<SummaryInput["kind"], string> = {
  account: "one customer account",
  initiative: "one initiative (a planned piece of work)",
  area: "one product area",
};

/** Pure: the model's JSON, cleaned. Points with no valid citation are dropped. */
export function cleanSummary(raw: unknown, ids: ReadonlySet<string>): AiSummaryBody | null {
  const v = raw as { summary?: unknown; points?: unknown } | null;
  if (!v || typeof v.summary !== "string" || !v.summary.trim()) return null;
  const points = Array.isArray(v.points) ? v.points : [];
  const out: AiSummaryBody["points"] = [];
  for (const p of points) {
    const q = p as { text?: unknown; cites?: unknown };
    if (typeof q?.text !== "string" || !q.text.trim()) continue;
    const cites = [...new Set((Array.isArray(q.cites) ? q.cites : [])
      .filter((c): c is string => typeof c === "string")
      .map(c => c.trim().toUpperCase())
      .filter(c => ids.has(c)))].slice(0, 6);
    if (!cites.length) continue;
    out.push({ text: q.text.trim().slice(0, 400), cites });
    if (out.length >= 6) break;
  }
  return { summary: v.summary.trim().slice(0, 600), points: out };
}

export async function summarizeRequests(input: SummaryInput): Promise<AiSummaryBody | null> {
  if (!aistackConfigured() || input.requests.length === 0) return null;
  const g = newGuard();
  const list = input.requests.slice(0, 60).map(r =>
    `[${r.shortId}] (${r.status}${r.account ? `, ${r.account}` : ""}) ${g.data(`${r.title}${r.body.trim() ? `: ${r.body.trim().replace(/\s+/g, " ").slice(0, 300)}` : ""}`)}`,
  ).join("\n");
  const prompt = `You summarize customer feedback about ${KIND[input.kind]}, "${input.name}", for a product manager. Group what customers asked for into at most 6 points, biggest first. Every point must cite the request ids it rests on, copied exactly from the list (like FB-12). Say only what the requests say. Plain words, no hype. ${NO_EM_DASH_RULE}
${g.rule}

Requests:
${list}

Respond with a single line of JSON only, no prose and no code fences:
{"summary":"<1-2 sentences>","points":[{"text":"<one sentence>","cites":["FB-1"]}]}`;
  const text = await aistackChat(prompt, { maxTokens: 900, temperature: 0.2, scope: "crumb/ai", guard: g });
  return cleanSummary(parseJsonLine(text), new Set(input.requests.map(r => r.shortId.toUpperCase())));
}
