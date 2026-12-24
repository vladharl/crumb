import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db, signals, signalReviews, signalTopics } from "@crumb/db";
import { currentTaxonomyVersion } from "./taxonomy";

// How often Crumb AI gets topics and sentiment right, from teammates' checks.
//   sample      signals picked at random for review: an unbiased estimate of
//               precision ("of what the AI put in a topic, how much belongs").
//   correction  a teammate moved a signal on their own: counted, but not in
//               precision, because people move the wrong ones more often.

/** -1..1 to the three labels a person judges: negative, mixed, positive. */
export function sentimentBucket(v: number | null | undefined): -1 | 0 | 1 | null {
  if (v == null) return null;
  return v <= -0.25 ? -1 : v >= 0.25 ? 1 : 0;
}

/** 95% Wilson interval for k right out of n. Honest at small n, unlike k/n ± 2σ. */
export function wilson(k: number, n: number): { p: number; lo: number; hi: number } | null {
  if (n <= 0) return null;
  const z = 1.96, p = k / n, d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n), m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return { p, lo: Math.max(0, (c - m) / d), hi: Math.min(1, (c + m) / d) };
}

export type ReviewInput = {
  via: "sample" | "correction";
  topicId: string | null;        // where the teammate says it belongs
  sentiment?: -1 | 0 | 1 | null; // their read of the sentiment, if they gave one
};

/**
 * Record a teammate's check and apply it to the signal. A signal the AI never
 * placed (or a teammate placed before) has nothing to judge: it is applied
 * but not counted.
 */
export async function reviewSignal(wsId: string, signalId: string, input: ReviewInput, by: string | null): Promise<{ ok: true; counted: boolean } | { ok: false; error: string }> {
  return db.transaction(async tx => {
    const [s] = await tx.select({ topicId: signals.topicId, topicSource: signals.topicSource, sentiment: signals.sentiment, sentimentSource: signals.sentimentSource, readAt: signals.readAt })
      .from(signals).where(and(eq(signals.id, signalId), eq(signals.workspaceId, wsId))).for("update").limit(1);
    if (!s) return { ok: false as const, error: "That feedback no longer exists." };
    let humanName: string | null = null;
    if (input.topicId) {
      const [t] = await tx.select({ name: signalTopics.name, status: signalTopics.status }).from(signalTopics)
        .where(and(eq(signalTopics.id, input.topicId), eq(signalTopics.workspaceId, wsId))).limit(1);
      if (!t || t.status === "retired") return { ok: false as const, error: "That topic no longer exists." };
      humanName = t.name;
    }
    const aiPlaced = s.topicSource === "ai" || (s.topicSource == null && s.readAt != null);
    const aiSaidSentiment = s.sentimentSource !== "human" && s.sentiment != null;
    const counted = aiPlaced || (input.sentiment != null && aiSaidSentiment);
    if (counted) {
      const [ai] = s.topicId ? await tx.select({ name: signalTopics.name }).from(signalTopics).where(eq(signalTopics.id, s.topicId)).limit(1) : [];
      await tx.insert(signalReviews).values({
        workspaceId: wsId, signalId, via: input.via,
        aiTopicId: aiPlaced ? s.topicId : null, aiTopicName: aiPlaced ? ai?.name ?? null : null,
        humanTopicId: input.topicId, humanTopicName: humanName,
        topicRight: aiPlaced && (s.topicId ?? null) === (input.topicId ?? null),
        aiSentiment: aiSaidSentiment ? s.sentiment : null,
        humanSentiment: input.sentiment ?? null,
        taxonomyVersion: await currentTaxonomyVersion(wsId),
        byWorkspaceUserId: by,
      });
    }
    await tx.update(signals).set({
      topicId: input.topicId, topicSource: "human",
      topicScore: input.topicId === s.topicId ? undefined : null,
      ...(input.sentiment != null ? { sentiment: input.sentiment, sentimentSource: "human" } : {}),
    }).where(eq(signals.id, signalId));
    return { ok: true as const, counted };
  });
}

export type SampleRow = {
  id: string; body: string; title: string | null; lang: string | null; gist: string | null; kind: string; rating: number | null;
  topic_id: string | null; topic: string | null; sentiment: number | null; occurred_at: string;
};

/**
 * Signals to check: AI-placed or AI-read, never reviewed, spread across topics
 * (at most `n / topics + 1` each) so a small topic gets checked too.
 */
export async function reviewSample(wsId: string, n = 20): Promise<SampleRow[]> {
  return [...await db.execute<SampleRow>(sql`
    WITH c AS (
      SELECT s.*, row_number() OVER (PARTITION BY s.topic_id ORDER BY md5(s.id::text || current_date::text)) AS k,
             count(*) OVER () AS total, dense_rank() OVER (ORDER BY s.topic_id NULLS LAST) AS g
      FROM signals s
      WHERE s.workspace_id = ${wsId} AND s.read_at IS NOT NULL AND coalesce(s.topic_source, 'ai') = 'ai'
        AND s.sentiment_source IS NULL AND s.occurred_at >= now() - interval '90 days'
        AND NOT EXISTS (SELECT 1 FROM signal_reviews r WHERE r.signal_id = s.id))
    SELECT c.id, c.body, c.title, c.lang, c.gist, c.kind, c.rating, c.topic_id, t.name AS topic, c.sentiment, c.occurred_at::text AS occurred_at
    FROM c LEFT JOIN signal_topics t ON t.id = c.topic_id
    WHERE c.k <= greatest(2, ${n} / greatest(1, (SELECT max(g) FROM c)) + 1)
    ORDER BY c.k, c.topic_id LIMIT ${n}`)];
}

export type TopicAccuracy = { id: string | null; name: string; checked: number; right: number; movedOut: number; missed: number };
export type AccuracyReport = {
  days: number;
  /** Precision: of the sampled signals the AI put in a topic, how many belong there. */
  sample: { checked: number; right: number; ci: ReturnType<typeof wilson> };
  sentiment: { checked: number; agree: number; ci: ReturnType<typeof wilson> };
  corrections: number;
  topics: TopicAccuracy[];
  weeks: Array<{ wk: string; checked: number; right: number }>;
  version: number;
};

export async function accuracyReport(wsId: string, days = 90): Promise<AccuracyReport> {
  const since = sql`r.workspace_id = ${wsId} AND r.created_at >= now() - make_interval(days => ${days})`;
  const BUCKET = sql`CASE WHEN r.ai_sentiment <= -0.25 THEN -1 WHEN r.ai_sentiment >= 0.25 THEN 1 ELSE 0 END`;
  const [[tot], topics, weeks, version] = await Promise.all([
    db.execute<{ checked: number; right: number; s_checked: number; s_agree: number; corrections: number }>(sql`
      SELECT count(*) FILTER (WHERE r.via = 'sample' AND r.ai_topic_name IS NOT NULL)::int AS checked,
             count(*) FILTER (WHERE r.via = 'sample' AND r.ai_topic_name IS NOT NULL AND r.topic_right)::int AS right,
             count(*) FILTER (WHERE r.human_sentiment IS NOT NULL AND r.ai_sentiment IS NOT NULL)::int AS s_checked,
             count(*) FILTER (WHERE r.human_sentiment IS NOT NULL AND r.ai_sentiment IS NOT NULL AND ${BUCKET} = r.human_sentiment)::int AS s_agree,
             count(*) FILTER (WHERE r.via = 'correction' AND NOT r.topic_right)::int AS corrections
      FROM signal_reviews r WHERE ${since}`),
    db.execute<{ id: string | null; name: string; checked: number; right: number; moved_out: number; missed: number }>(sql`
      WITH ai AS (
        SELECT r.ai_topic_id AS id, coalesce(t.name, r.ai_topic_name, 'No topic') AS name,
               count(*) FILTER (WHERE r.via = 'sample')::int AS checked,
               count(*) FILTER (WHERE r.via = 'sample' AND r.topic_right)::int AS right,
               count(*) FILTER (WHERE NOT r.topic_right AND r.ai_topic_id IS NOT NULL)::int AS moved_out
        FROM signal_reviews r LEFT JOIN signal_topics t ON t.id = r.ai_topic_id
        WHERE ${since} GROUP BY 1, 2),
      miss AS (
        SELECT r.human_topic_id AS id, count(*)::int AS missed FROM signal_reviews r
        WHERE ${since} AND NOT r.topic_right AND r.human_topic_id IS NOT NULL GROUP BY 1)
      SELECT coalesce(ai.id, miss.id) AS id, coalesce(ai.name, t.name, 'Removed topic') AS name,
             coalesce(ai.checked, 0) AS checked, coalesce(ai.right, 0) AS right, coalesce(ai.moved_out, 0) AS moved_out, coalesce(miss.missed, 0) AS missed
      FROM ai FULL JOIN miss ON miss.id = ai.id LEFT JOIN signal_topics t ON t.id = miss.id
      ORDER BY 3 DESC, 2`),
    db.execute<{ wk: string; checked: number; right: number }>(sql`
      SELECT to_char(date_trunc('week', r.created_at), 'YYYY-MM-DD') AS wk, count(*)::int AS checked, count(*) FILTER (WHERE r.topic_right)::int AS right
      FROM signal_reviews r WHERE ${since} AND r.via = 'sample' AND r.ai_topic_name IS NOT NULL GROUP BY 1 ORDER BY 1`),
    currentTaxonomyVersion(wsId),
  ]);
  return {
    days,
    sample: { checked: tot?.checked ?? 0, right: tot?.right ?? 0, ci: wilson(tot?.right ?? 0, tot?.checked ?? 0) },
    sentiment: { checked: tot?.s_checked ?? 0, agree: tot?.s_agree ?? 0, ci: wilson(tot?.s_agree ?? 0, tot?.s_checked ?? 0) },
    corrections: tot?.corrections ?? 0,
    topics: topics.map(t => ({ id: t.id, name: t.name, checked: t.checked, right: t.right, movedOut: t.moved_out, missed: t.missed })),
    weeks: [...weeks],
    version,
  };
}
