import "server-only";
import type { AiSummaryBody } from "@crumb/db";

// Community-edition stub for lib/ai/summarize.ts: AI summaries are Cloud-only.

export function summarizeConfigured(): boolean {
  return false;
}

export type SummaryInput = {
  kind: "account" | "initiative" | "area";
  name: string;
  requests: Array<{ shortId: string; title: string; body: string; account?: string | null; status: string }>;
};

export function cleanSummary(_raw: unknown, _ids: ReadonlySet<string>): AiSummaryBody | null {
  return null;
}

export async function summarizeRequests(_input: SummaryInput): Promise<AiSummaryBody | null> {
  return null;
}
