import "server-only";
import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { db, signals, signalTopics, type Workspace } from "@crumb/db";
import { embedBatch, embeddingsConfigured, EMBEDDINGS_MODEL } from "@/lib/ai/embeddings";
import { nameTopic, readSignals, signalsAiConfigured } from "@/lib/ai/signals";
import { hasFeature } from "@/lib/entitlements";
import { consumeAiUnits, signalsAiCap } from "@/lib/usage";
import { runAiScoped } from "@/lib/ai/scope";
import { log } from "@/lib/log";
import { addToCentroid, greedyClusters, nearest, type TopicVec } from "./cluster";
import { bumpTaxonomy } from "./taxonomy";

// Crumb AI over signals, one workspace at a time, in four steps:
//   1. embed   new signals, in their own language (a multilingual model), 64 a call
//   2. place   each one in the nearest topic, if close enough
//   3. read    sentiment, sentiment per topic and an English gist, 20 a call
//   4. find    new topics: cluster what nothing caught, name each cluster
// Cloud only (the AI modules are stubs on self-host). Paid from the
// "signals_ai" allowance: one unit per signal embedded, one per signal read.
// A run stops at its time budget; the rest waits for the next run.

const EMBED_BATCH = 64;
const READ_BATCH = 20;
const MAX_PER_RUN = 2000;

// Similarity floors, tuned on Qwen3-Embedding. Env overrides for other models;
// the gold-set eval reports precision at the floor in use.
const num = (k: string, d: number) => { const v = Number(process.env[k]); return Number.isFinite(v) && v > 0 && v < 1 ? v : d; };
export const PLACE_MIN = () => num("CRUMB_SIGNALS_PLACE_MIN", 0.6);
export const CLUSTER_MIN = () => num("CRUMB_SIGNALS_CLUSTER_MIN", 0.62);
export const PARENT_MIN = () => num("CRUMB_SIGNALS_PARENT_MIN", 0.5);
// Emerging topics turn active on their own after two weeks.
const EMERGING_DAYS = 14;

export type ProcessResult = { embedded: number; placed: number; read: number; newTopics: string[]; skipped?: string };

export function signalsAiReady(ws: Pick<Workspace, "planId" | "subscriptionStatus" | "trialEndsAt" | "aiDisabled">): boolean {
  return hasFeature(ws, "ai") && signalsAiConfigured() && embeddingsConfigured();
}

export async function activeTopics(wsId: string): Promise<Array<TopicVec & { name: string; parentId: string | null; n: number }>> {
  const rows = await db.select({ id: signalTopics.id, name: signalTopics.name, parentId: signalTopics.parentId, centroid: signalTopics.centroid, n: signalTopics.centroidN })
    .from(signalTopics).where(and(eq(signalTopics.workspaceId, wsId), ne(signalTopics.status, "retired")));
  return rows.filter(r => r.centroid).map(r => ({ id: r.id, name: r.name, parentId: r.parentId, centroid: r.centroid!, n: r.n }));
}

export async function processWorkspace(ws: Workspace, budgetMs = 60_000): Promise<ProcessResult> {
  const res: ProcessResult = { embedded: 0, placed: 0, read: 0, newTopics: [] };
  if (!signalsAiReady(ws)) return { ...res, skipped: "ai_off" };
  const deadline = Date.now() + budgetMs;
  const cap = signalsAiCap(ws);
  // Sources an admin turned AI off for (Settings > Privacy and AI) are never sent.
  const offKinds = [...new Set((ws.aiOffSources ?? []).flatMap(s => (s === "native" ? ["crumb", "api", "reaction"] : s === "appstore" ? ["appstore", "testflight"] : [s])))];
  const notOff = offKinds.length ? sql`${signals.kind} NOT IN (${sql.join(offKinds.map(k => sql`${k}`), sql`, `)})` : sql`true`;
  return runAiScoped({ noFallback: ws.aiFallbackDisabled === true }, async () => {
    const topics = await activeTopics(ws.id);

    // 1 + 2. Embed and place.
    while (Date.now() < deadline && res.embedded < MAX_PER_RUN) {
      const todo = (await db.select({ id: signals.id, kind: signals.kind, title: signals.title, body: signals.body })
        .from(signals).where(and(eq(signals.workspaceId, ws.id), isNull(signals.embeddedAt), notOff))
        .orderBy(asc(signals.createdAt)).limit(EMBED_BATCH));
      if (!todo.length) break;
      const granted = await consumeAiUnits(ws, "signals_ai", cap, todo.length);
      if (!granted) { res.skipped = "cap"; break; }
      const batch = todo.slice(0, granted);
      const vecs = await embedBatch(batch.map(r => [r.title, r.body].filter(Boolean).join("\n").slice(0, 2000)));
      if (vecs.every(v => !v)) { res.skipped = "embed_failed"; break; }
      // One statement per batch: the vectors, and the topic each lands in.
      const rows: Array<{ id: string; e: string; t: string | null; sc: number | null }> = [];
      for (let i = 0; i < batch.length; i++) {
        const v = vecs[i];
        if (!v) continue;
        const hit = nearest(v, topics, PLACE_MIN());
        rows.push({ id: batch[i]!.id, e: `[${v.join(",")}]`, t: hit?.id ?? null, sc: hit?.score ?? null });
        if (hit) res.placed++;
        res.embedded++;
      }
      await saveEmbeddings(rows);
      // A text the model could not embed waits for the next run, so this one
      // doesn't spend the allowance on it again and again.
      if (rows.length < batch.length) { res.skipped = "embed_partial"; break; }
    }

    // 3. Find new topics, at most hourly, before the read so it can name them.
    if (Date.now() < deadline) res.newTopics = await discoverTopics(ws, topics);
    const named = res.newTopics.length ? await activeTopics(ws.id) : topics;
    if (res.newTopics.length) res.placed += await placeLoose(ws.id, named);

    // 4. Read sentiment, aspects and gists.
    const names = named.map(t => t.name);
    const byName = new Map(named.map(t => [t.name, t.id]));
    while (Date.now() < deadline && res.read < MAX_PER_RUN) {
      const todo = await db.select({ id: signals.id, title: signals.title, body: signals.body, lang: signals.lang })
        .from(signals).where(and(eq(signals.workspaceId, ws.id), isNull(signals.readAt), sql`${signals.embeddedAt} IS NOT NULL`, notOff))
        .orderBy(asc(signals.createdAt)).limit(READ_BATCH);
      if (!todo.length) break;
      const granted = await consumeAiUnits(ws, "signals_ai", cap, todo.length);
      if (!granted) { res.skipped = "cap"; break; }
      const batch = todo.slice(0, granted);
      const out = await readSignals(batch.map(r => ({ id: r.id, text: [r.title, r.body].filter(Boolean).join(". "), lang: r.lang })), names);
      if (!out) { res.skipped = "read_failed"; break; }
      const got = new Map(out.map(o => [o.id, o]));
      await saveReads(batch.map(r => {
        const o = got.get(r.id);
        return o ? {
          id: r.id, sentiment: o.sentiment,
          aspects: o.aspects.map(a => ({ t: byName.get(a.topic)!, s: a.sentiment })).filter(a => a.t),
          gist: r.lang && r.lang !== "en" ? o.gist : null,
        } : { id: r.id, sentiment: null, aspects: null, gist: null, missed: true };
      }));
      res.read += batch.length;
    }

    log.info("signals processed", { scope: "crumb/signals", workspaceId: ws.id, model: EMBEDDINGS_MODEL, ...res });
    return res;
  });
}

// Writes a batch of embeddings, and the topic each landed in. A teammate's
// placement stays.
async function saveEmbeddings(rows: Array<{ id: string; e: string; t: string | null; sc: number | null }>) {
  if (!rows.length) return;
  await db.execute(sql`
    UPDATE signals s SET embedding = v.e::vector, embedded_at = now(),
      topic_id    = CASE WHEN v.t IS NOT NULL AND s.topic_source IS DISTINCT FROM 'human' THEN v.t ELSE s.topic_id END,
      topic_score = CASE WHEN v.t IS NOT NULL AND s.topic_source IS DISTINCT FROM 'human' THEN v.sc ELSE s.topic_score END,
      topic_source = CASE WHEN v.t IS NOT NULL AND s.topic_source IS DISTINCT FROM 'human' THEN 'ai' ELSE s.topic_source END
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS v(id uuid, e text, t uuid, sc float8)
    WHERE s.id = v.id`);
}

// Writes a batch of reads. A signal the model skipped is marked read with no
// sentiment. A sentiment a teammate set stays.
async function saveReads(rows: Array<{ id: string; sentiment: number | null; aspects: Array<{ t: string; s: number }> | null; gist: string | null; missed?: boolean }>) {
  if (!rows.length) return;
  await db.execute(sql`
    UPDATE signals s SET read_at = now(),
      sentiment = CASE WHEN v.missed OR s.sentiment_source = 'human' THEN s.sentiment ELSE v.sentiment END,
      aspects   = CASE WHEN v.missed THEN s.aspects ELSE v.aspects END,
      gist      = CASE WHEN v.missed THEN s.gist ELSE v.gist END
    FROM jsonb_to_recordset(${JSON.stringify(rows.map(r => ({ ...r, missed: !!r.missed })))}::jsonb)
      AS v(id uuid, sentiment float8, aspects jsonb, gist text, missed boolean)
    WHERE s.id = v.id`);
}

async function discoverTopics(ws: Workspace, topics: Array<TopicVec & { name: string; parentId: string | null; n: number }>): Promise<string[]> {
  const [last] = await db.execute<{ at: string | null }>(sql`
    SELECT max(created_at)::text AS at FROM signal_taxonomy_versions WHERE workspace_id = ${ws.id} AND by_workspace_user_id IS NULL AND note LIKE 'Crumb AI%'`);
  if (last?.at && Date.now() - Date.parse(last.at) < 60 * 60_000) return [];
  const loose = await db.select({ id: signals.id, embedding: signals.embedding, title: signals.title, body: signals.body })
    .from(signals)
    .where(and(eq(signals.workspaceId, ws.id), isNull(signals.topicId), sql`${signals.embedding} IS NOT NULL`, sql`${signals.occurredAt} >= now() - interval '60 days'`))
    .orderBy(sql`${signals.occurredAt} DESC`).limit(3000);
  const minSize = Math.max(5, Math.ceil(loose.length * 0.02));
  if (loose.length < minSize) return [];
  const clusters = greedyClusters(loose.map(l => l.embedding!), CLUSTER_MIN(), minSize).slice(0, 8);
  const made: string[] = [];
  const taken = topics.map(t => t.name);
  for (const c of clusters) {
    const samples = c.members.slice(0, 12).map(i => [loose[i]!.title, loose[i]!.body].filter(Boolean).join(". "));
    if (!await consumeAiUnits(ws, "signals_ai", signalsAiCap(ws), 1)) break;
    const named = await nameTopic(samples, [...taken, ...made]);
    if (!named || taken.concat(made).some(n => n.toLowerCase() === named.name.toLowerCase())) continue;
    const parent = nearest(c.centroid, topics.filter(t => !t.parentId), PARENT_MIN());
    const ids = c.members.map(i => loose[i]!.id);
    await db.transaction(async tx => {
      const [row] = await tx.insert(signalTopics).values({
        workspaceId: ws.id, name: named.name, description: named.description || null, parentId: parent?.id ?? null,
        status: "emerging", origin: "ai", centroid: c.centroid, centroidN: c.members.length,
      }).returning({ id: signalTopics.id });
      await tx.update(signals).set({ topicId: row!.id, topicSource: "ai", topicScore: null })
        .where(and(inArray(signals.id, ids), isNull(signals.topicId)));
      await bumpTaxonomy(tx, ws.id, `Crumb AI found "${named.name}"${parent ? ` under "${topics.find(t => t.id === parent.id)?.name}"` : ""} (from ${c.members.length} pieces of feedback)`, null);
    });
    made.push(named.name);
  }
  // Emerging topics old enough turn active.
  await db.execute(sql`UPDATE signal_topics SET status = 'active', updated_at = now()
    WHERE workspace_id = ${ws.id} AND status = 'emerging' AND created_at < now() - make_interval(days => ${EMERGING_DAYS})`);
  return made;
}

// A teammate moved a signal: the topic learns from it (its centroid shifts
// toward the signal), and the placement stays theirs.
// Signals embedded before a topic existed: place each in the nearest topic,
// if close enough. Runs after Crumb finds topics and after a teammate adds one.
export async function placeLoose(wsId: string, topics?: TopicVec[]): Promise<number> {
  const ts = topics ?? await activeTopics(wsId);
  if (!ts.some(t => t.centroid)) return 0;
  const loose = await db.select({ id: signals.id, embedding: signals.embedding }).from(signals)
    .where(and(eq(signals.workspaceId, wsId), isNull(signals.topicId), isNull(signals.topicSource), sql`${signals.embedding} IS NOT NULL`,
      sql`${signals.occurredAt} >= now() - interval '90 days'`))
    .orderBy(sql`${signals.occurredAt} DESC`).limit(5000);
  const byTopic = new Map<string, Array<{ id: string; score: number }>>();
  for (const l of loose) {
    const hit = nearest(l.embedding!, ts, PLACE_MIN());
    if (hit) byTopic.set(hit.id, [...(byTopic.get(hit.id) ?? []), { id: l.id, score: hit.score }]);
  }
  let n = 0;
  for (const [topicId, rows] of byTopic) {
    for (const r of rows) {
      await db.update(signals).set({ topicId, topicScore: r.score, topicSource: "ai" })
        .where(and(eq(signals.id, r.id), isNull(signals.topicId), isNull(signals.topicSource)));
    }
    n += rows.length;
  }
  return n;
}

export async function learnPlacement(topicId: string, embedding: number[] | null): Promise<void> {
  if (!embedding) return;
  const [t] = await db.select({ c: signalTopics.centroid, n: signalTopics.centroidN }).from(signalTopics).where(eq(signalTopics.id, topicId)).limit(1);
  if (!t) return;
  const c = t.c ? addToCentroid(t.c, t.n, embedding) : embedding;
  await db.update(signalTopics).set({ centroid: c, centroidN: t.n + 1, updatedAt: new Date() }).where(eq(signalTopics.id, topicId));
}
