import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db, signalEvals, type EvalResult, type GoldRow, type Workspace } from "@crumb/db";
import { embedBatch, EMBEDDINGS_MODEL } from "@/lib/ai/embeddings";
import { readSignals } from "@/lib/ai/signals";
import { consumeAiUnits } from "@/lib/usage";
import { runAiScoped } from "@/lib/ai/scope";
import { log } from "@/lib/log";
import { parseObjects } from "./parse";
import { dot } from "./cluster";
import { activeTopics, PLACE_MIN, signalsAiReady } from "./process";
import { sentimentBucket } from "./accuracy";

// Gold-set eval: a buyer's own labeled examples (text, the topic it belongs
// in, optionally its sentiment), run through the same embedding and
// placement as live signals, then scored. Nothing is saved as a signal.
// Queued on upload; the signals cron runs it.

export const MAX_GOLD = 2000;
const FLOORS = [0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8];

const pick = (o: Record<string, unknown>, keys: string[]) => {
  for (const [k, v] of Object.entries(o)) if (keys.includes(k.toLowerCase().replace(/[^a-z]/g, ""))) return typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";
  return "";
};

/** "negative", "neg", "-1", "1 star"... to -1, 0, 1. Blank is no label. */
export function sentimentLabel(v: string): GoldRow["sentiment"] {
  const s = v.trim().toLowerCase();
  if (!s) return null;
  if (/^(neg|negative|bad|-1)/.test(s)) return -1;
  if (/^(pos|positive|good|\+?1$)/.test(s)) return 1;
  if (/^(neu|neutral|mixed|0)/.test(s)) return 0;
  return null;
}

export function parseGold(text: string): { rows: GoldRow[]; skipped: number; error?: string } {
  const parsed = parseObjects(text);
  if ("error" in parsed) return { rows: [], skipped: 0, error: parsed.error };
  if (parsed.objects.length > MAX_GOLD) return { rows: [], skipped: 0, error: `Too many rows (max ${MAX_GOLD.toLocaleString("en-US")} per test).` };
  const rows: GoldRow[] = [];
  let skipped = 0;
  for (const o of parsed.objects) {
    const textV = o && typeof o === "object" ? pick(o, ["text", "body", "feedback", "comment", "review", "reviewtext"]) : "";
    if (!textV) { skipped++; continue; }
    const topic = pick(o, ["topic", "theme", "label", "expectedtopic", "category"]);
    const sentiment = sentimentLabel(pick(o, ["sentiment", "tone", "polarity"]));
    if (!topic && sentiment == null) { skipped++; continue; }
    rows.push({ text: textV.slice(0, 2000), lang: pick(o, ["lang", "language", "locale"]).slice(0, 8).toLowerCase() || null,
      topic: topic ? (/^(none|no topic|-)$/i.test(topic) ? "" : topic.slice(0, 80)) : null, sentiment });
  }
  if (!rows.length) return { rows, skipped, error: "No labeled rows. Give each row a text column and a topic or sentiment column." };
  return { rows, skipped };
}

type Topic = { id: string; name: string; parentId: string | null; centroid: number[] };

/**
 * Pure scoring. `best[i]` is row i's nearest topic and its similarity. A row
 * counts as right when the expected topic is the one placed, or that topic's
 * parent ("Login" is right for a row placed in "Login > Crashes"). An
 * expected topic of "" means "no topic": right when nothing clears the floor.
 */
export function scoreTopics(rows: GoldRow[], best: Array<{ topic: Topic; score: number } | null>, topics: Topic[], floor: number) {
  const byId = new Map(topics.map(t => [t.id, t]));
  const names = (t: Topic) => [t.name, ...(t.parentId && byId.get(t.parentId) ? [byId.get(t.parentId)!.name] : [])].map(n => n.toLowerCase());
  let labeled = 0, correct = 0, abstained = 0, placed = 0, placedRight = 0;
  const per = new Map<string, { name: string; tp: number; fp: number; fn: number }>();
  const bump = (name: string, k: "tp" | "fp" | "fn") => {
    const key = name.toLowerCase();
    const e = per.get(key) ?? { name, tp: 0, fp: 0, fn: 0 };
    e[k]++; per.set(key, e);
  };
  const confusion = new Map<string, number>();
  rows.forEach((r, i) => {
    if (r.topic == null) return;
    labeled++;
    const b = best[i];
    const got = b && b.score >= floor ? b.topic : null;
    if (!got) abstained++; else placed++;
    const ok = r.topic === "" ? !got : !!got && names(got).includes(r.topic.toLowerCase());
    if (ok) { correct++; if (got) { placedRight++; bump(r.topic, "tp"); } return; }
    if (got) bump(got.name, "fp");
    if (r.topic) bump(r.topic, "fn");
    const key = `${r.topic || "No topic"}\u0000${got?.name ?? "No topic"}`;
    confusion.set(key, (confusion.get(key) ?? 0) + 1);
  });
  return {
    labeled, correct, abstained, placed, placedRight,
    perTopic: [...per.values()].sort((a, b) => b.tp + b.fn - (a.tp + a.fn)),
    confusion: [...confusion].map(([k, n]) => { const [expected, got] = k.split("\u0000"); return { expected: expected!, got: got!, n }; })
      .sort((a, b) => b.n - a.n).slice(0, 20),
  };
}

export async function runEval(ws: Workspace, evalId: string, budgetMs = 90_000): Promise<"done" | "failed" | "waiting"> {
  const [ev] = await db.select().from(signalEvals).where(and(eq(signalEvals.id, evalId), eq(signalEvals.workspaceId, ws.id))).limit(1);
  if (!ev) return "failed";
  const fail = async (error: string) => {
    await db.update(signalEvals).set({ status: "failed", error, finishedAt: new Date() }).where(eq(signalEvals.id, evalId));
    return "failed" as const;
  };
  if (!signalsAiReady(ws)) return fail("Crumb AI is off for this workspace.");
  const topics = (await activeTopics(ws.id)) as Topic[];
  if (!topics.length && ev.rows.some(r => r.topic)) return fail("There are no topics to test yet.");
  // One operation per batch below: reserve all of it up front.
  const units = Math.ceil(ev.rows.length / 64) + Math.ceil(ev.rows.filter(r => r.sentiment != null).length / 20);
  const granted = await consumeAiUnits(ws, "signals_ai", units);
  if (granted < units) return fail(`This test needs ${units.toLocaleString("en-US")} AI operations and this month has ${granted.toLocaleString("en-US")} left for background work.`);
  const deadline = Date.now() + budgetMs;
  return runAiScoped({ noFallback: ws.aiFallbackDisabled === true, background: true }, async () => {
    const best: Array<{ topic: Topic; score: number } | null> = [];
    for (let i = 0; i < ev.rows.length; i += 64) {
      if (Date.now() > deadline) return fail("The test ran out of time. Try fewer rows.");
      const vecs = await embedBatch(ev.rows.slice(i, i + 64).map(r => r.text));
      if (vecs.every(v => !v)) return fail("The embedding model did not answer.");
      for (const v of vecs) {
        let top: { topic: Topic; score: number } | null = null;
        if (v) for (const t of topics) { const sc = dot(v, t.centroid); if (!top || sc > top.score) top = { topic: t, score: sc }; }
        best.push(top);
      }
    }
    const floor = PLACE_MIN();
    const at = scoreTopics(ev.rows, best, topics, floor);
    const sweep = FLOORS.map(f => {
      const s = scoreTopics(ev.rows, best, topics, f);
      return { placeMin: f, precision: s.placed ? s.placedRight / s.placed : 0, coverage: s.labeled ? s.placed / s.labeled : 0 };
    });
    // Sentiment: the same read call live signals get, with the topic names.
    let sLabeled = 0, sCorrect = 0;
    const withSent = ev.rows.map((r, i) => ({ r, i })).filter(x => x.r.sentiment != null);
    for (let i = 0; i < withSent.length; i += 20) {
      if (Date.now() > deadline) return fail("The test ran out of time. Try fewer rows.");
      const batch = withSent.slice(i, i + 20);
      const out = await readSignals(batch.map(b => ({ id: String(b.i), text: b.r.text, lang: b.r.lang })), topics.map(t => t.name));
      if (!out) return fail("The chat model did not answer.");
      const got = new Map(out.map(o => [o.id, sentimentBucket(o.sentiment)]));
      for (const b of batch) { sLabeled++; if (got.get(String(b.i)) === b.r.sentiment) sCorrect++; }
    }
    const result: EvalResult = {
      n: ev.rows.length, placeMin: floor, model: EMBEDDINGS_MODEL,
      topic: { labeled: at.labeled, correct: at.correct, abstained: at.abstained, perTopic: at.perTopic, confusion: at.confusion },
      sentiment: { labeled: sLabeled, correct: sCorrect },
      sweep,
    };
    await db.update(signalEvals).set({ status: "done", result, finishedAt: new Date() }).where(eq(signalEvals.id, evalId));
    log.info("signals eval done", { scope: "crumb/signals", workspaceId: ws.id, evalId, n: result.n });
    return "done" as const;
  });
}

/** Claim and run the oldest queued test for a workspace. An abandoned run is retried after 15 minutes. */
export async function runQueuedEval(ws: Workspace, budgetMs: number): Promise<string | null> {
  const [claimed] = await db.execute<{ id: string }>(sql`
    UPDATE signal_evals SET status = 'running', started_at = now()
    WHERE id = (SELECT id FROM signal_evals WHERE workspace_id = ${ws.id}
                AND (status = 'queued' OR (status = 'running' AND started_at < now() - interval '15 minutes'))
                ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING id`);
  if (!claimed) return null;
  try { return await runEval(ws, claimed.id, budgetMs); }
  catch (err) {
    log.error("signals eval failed", { scope: "crumb/signals", workspaceId: ws.id, err });
    await db.update(signalEvals).set({ status: "failed", error: "Something went wrong running the test.", finishedAt: new Date() }).where(eq(signalEvals.id, claimed.id));
    return "failed";
  }
}
