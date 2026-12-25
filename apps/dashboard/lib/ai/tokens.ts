import "server-only";
import { sql } from "drizzle-orm";
import { aiTokens, db } from "@crumb/db";
import { log } from "@/lib/log";

// What the model servers say each workspace's calls used, per UTC day and
// model. Only counts, never text. A server that reports no usage still counts
// as a call. Never throws: a lost count must not cost the answer.
export type ServerUsage = { prompt_tokens?: unknown; completion_tokens?: unknown };

const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

export async function recordTokens(workspaceId: string, model: string, usage: ServerUsage | null | undefined, now = new Date()): Promise<void> {
  const input = count(usage?.prompt_tokens);
  const output = count(usage?.completion_tokens);
  try {
    await db.insert(aiTokens)
      .values({ workspaceId, day: now.toISOString().slice(0, 10), model, calls: 1, input, output })
      .onConflictDoUpdate({
        target: [aiTokens.workspaceId, aiTokens.day, aiTokens.model],
        set: { calls: sql`${aiTokens.calls} + 1`, input: sql`${aiTokens.input} + ${input}`, output: sql`${aiTokens.output} + ${output}` },
      });
  } catch (err) {
    log.error("ai token count failed", { scope: "crumb/ai", workspaceId, err });
  }
}
