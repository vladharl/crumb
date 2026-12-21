import { afterAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, signals, signalEvals, signalReviews, workspaces } from "@crumb/db";

// A fake multilingual embedding: one dimension per concept, found in several
// languages, so the same complaint in Spanish and English lands together.
const CONCEPTS: Array<[RegExp, number]> = [[/crash|se cierra|absturz/i, 0], [/battery|akku/i, 1], [/dark mode|modo oscuro/i, 2]];
const fakeVec = (t: string) => {
  const v = new Array(1024).fill(0);
  for (const [re, d] of CONCEPTS) if (re.test(t)) v[d] = 1;
  v[10 + (t.length % 50)] = 0.2; // a little noise per text
  const n = Math.hypot(...v) || 1;
  return v.map(x => x / n);
};

vi.mock("@/lib/ai/embeddings", () => ({
  EMBEDDINGS_MODEL: "fake",
  embeddingsConfigured: () => true,
  embedBatch: async (ts: string[]) => ts.map(fakeVec),
  embedText: async (t: string) => fakeVec(t),
}));
vi.mock("@/lib/ai/signals", async importOriginal => {
  const real = await importOriginal<typeof import("@/lib/ai/signals")>();
  return {
    ...real,
    signalsAiConfigured: () => true,
    readSignals: async (batch: Array<{ id: string; text: string }>, topics: string[]) => batch.map(b => ({
      id: b.id, sentiment: /love|encanta/i.test(b.text) ? 0.8 : -0.7,
      aspects: topics.filter(t => t === "Crashes" && /crash|se cierra|absturz/i.test(b.text)).map(t => ({ topic: t, sentiment: -0.9 })),
      gist: "gist",
    })),
    nameTopic: async (samples: string[]) => ({
      name: /crash|se cierra|absturz/i.test(samples.join(" ")) ? "Crashes" : /battery|akku/i.test(samples.join(" ")) ? "Battery drain" : "Dark mode",
      description: "",
    }),
  };
});

// Topics are Cloud only.
const tierBefore = process.env.CRUMB_TIER;
process.env.CRUMB_TIER = "cloud";
afterAll(() => { if (tierBefore === undefined) delete process.env.CRUMB_TIER; else process.env.CRUMB_TIER = tierBefore; });

const { createTopic } = await import("@/lib/signals/taxonomy");
const { accuracyReport, reviewSample, reviewSignal, sentimentBucket, wilson } = await import("@/lib/signals/accuracy");
const { parseGold, runQueuedEval, scoreTopics, sentimentLabel } = await import("@/lib/signals/eval");

const made: string[] = [];
async function workspace() {
  const [ws] = await db.insert(workspaces).values({ slug: `acc-${randomUUID().slice(0, 8)}`, name: "Accuracy", planId: "growth", subscriptionStatus: "active" }).returning();
  made.push(ws!.id);
  return ws!;
}
afterAll(async () => { for (const id of made) await db.delete(workspaces).where(eq(workspaces.id, id)); });

describe("accuracy math", () => {
  it("gives an honest range at small samples", () => {
    const small = wilson(9, 10)!, big = wilson(900, 1000)!;
    expect(small.p).toBeCloseTo(0.9);
    expect(small.lo).toBeLessThan(0.65);
    expect(small.hi).toBeLessThan(1);
    expect(big.hi - big.lo).toBeLessThan(0.05);
    expect(wilson(0, 0)).toBeNull();
  });

  it("buckets sentiment the way a person judges it", () => {
    expect([sentimentBucket(-0.8), sentimentBucket(0.1), sentimentBucket(0.3), sentimentBucket(null)]).toEqual([-1, 0, 1, null]);
    expect(["Negative", "neutral", "pos", "+1", "", "meh"].map(sentimentLabel)).toEqual([-1, 0, 1, 1, null, null]);
  });

  it("reads a gold file and skips rows with no label", () => {
    const g = parseGold("Text,Topic,Sentiment,Language\nApp crashes,Crashes,negative,en\nLove it,,positive,en\nNo label here,,,\nUnrelated,none,,fr");
    expect(g.error).toBeUndefined();
    expect(g.skipped).toBe(1);
    expect(g.rows).toEqual([
      { text: "App crashes", lang: "en", topic: "Crashes", sentiment: -1 },
      { text: "Love it", lang: "en", topic: null, sentiment: 1 },
      { text: "Unrelated", lang: "fr", topic: "", sentiment: null },
    ]);
    expect(parseGold("text\nhello").error).toMatch(/No labeled rows/);
  });

  it("scores topics with parents, abstentions and a floor", () => {
    const parent = { id: "p", name: "Login", parentId: null, centroid: [] };
    const child = { id: "c", name: "Login crashes", parentId: "p", centroid: [] };
    const other = { id: "o", name: "Battery", parentId: null, centroid: [] };
    const rows = [
      { text: "a", lang: null, topic: "Login", sentiment: null },    // placed in child: right
      { text: "b", lang: null, topic: "Battery", sentiment: null },  // placed in login: wrong
      { text: "c", lang: null, topic: "", sentiment: null },         // below floor: right
      { text: "d", lang: null, topic: "Battery", sentiment: null },  // below floor: missed
    ];
    const best = [{ topic: child, score: 0.9 }, { topic: child, score: 0.7 }, { topic: other, score: 0.3 }, { topic: other, score: 0.5 }];
    const r = scoreTopics(rows, best, [parent, child, other], 0.6);
    expect(r).toMatchObject({ labeled: 4, correct: 2, abstained: 2, placed: 2, placedRight: 1 });
    expect(r.perTopic.find(t => t.name === "Battery")).toEqual({ name: "Battery", tp: 0, fp: 0, fn: 2 });
    expect(r.confusion[0]).toEqual({ expected: "Battery", got: "Login crashes", n: 1 });
    expect(scoreTopics(rows, best, [parent, child, other], 0.45).correct).toBe(3);
  });
});

describe("reviews", () => {
  it("counts sample checks in precision, corrections apart, and never lets the AI undo them", async () => {
    const ws = await workspace();
    const crash = await createTopic(ws.id, { name: "Crashes", description: null, parentId: null, centroid: fakeVec("crash") }, null);
    const bat = await createTopic(ws.id, { name: "Battery drain", description: null, parentId: null, centroid: fakeVec("battery") }, null);
    const now = new Date();
    const rows = await db.insert(signals).values([
      { body: "crash 1", topicId: crash.id!, sentiment: -0.8 },
      { body: "crash 2", topicId: crash.id!, sentiment: -0.8 },
      { body: "battery but filed as crash", topicId: crash.id!, sentiment: 0.5 },
      { body: "battery 1", topicId: bat.id!, sentiment: -0.6 },
      { body: "loose", topicId: null, sentiment: 0 },
    ].map((r, i) => ({ ...r, workspaceId: ws.id, kind: "api", externalId: `r${i}`, occurredAt: now, readAt: now, embeddedAt: now, topicSource: r.topicId ? "ai" : null }))).returning();
    const sample = await reviewSample(ws.id, 20);
    expect(sample).toHaveLength(5);

    await reviewSignal(ws.id, rows[0]!.id, { via: "sample", topicId: crash.id!, sentiment: -1 }, null);
    await reviewSignal(ws.id, rows[1]!.id, { via: "sample", topicId: crash.id!, sentiment: 0 }, null);
    await reviewSignal(ws.id, rows[2]!.id, { via: "sample", topicId: bat.id!, sentiment: -1 }, null);
    await reviewSignal(ws.id, rows[3]!.id, { via: "correction", topicId: null }, null);
    expect(await reviewSignal(ws.id, rows[3]!.id, { via: "correction", topicId: crash.id! }, null)).toEqual({ ok: true, counted: false }); // already a teammate's

    const rep = await accuracyReport(ws.id);
    expect(rep.sample).toMatchObject({ checked: 3, right: 2 });
    expect(rep.sentiment).toMatchObject({ checked: 3, agree: 1 });
    expect(rep.corrections).toBe(1);
    const c = rep.topics.find(t => t.name === "Crashes")!;
    expect(c).toMatchObject({ checked: 3, right: 2, movedOut: 1 });
    expect(rep.topics.find(t => t.name === "Battery drain")).toMatchObject({ movedOut: 1, missed: 1 });

    const [fixed] = await db.select().from(signals).where(eq(signals.id, rows[2]!.id));
    expect(fixed).toMatchObject({ topicId: bat.id, topicSource: "human", sentiment: -1, sentimentSource: "human" });
    expect((await reviewSample(ws.id, 20)).map(r => r.id)).toEqual([rows[4]!.id]);
    expect(await db.select().from(signalReviews).where(eq(signalReviews.workspaceId, ws.id))).toHaveLength(4);
  });
});

describe("gold-set test", () => {
  it("runs a queued test against the live topics", async () => {
    const ws = await workspace();
    await createTopic(ws.id, { name: "Crashes", description: null, parentId: null, centroid: fakeVec("crash") }, null);
    await createTopic(ws.id, { name: "Battery drain", description: null, parentId: null, centroid: fakeVec("battery") }, null);
    const g = parseGold([
      "text,topic,sentiment",
      "App crash on start,Crashes,negative",
      "La aplicación se cierra,Crashes,negative",
      "Battery drains fast,Battery drain,negative",
      "I love it,none,positive",
      "Dark mode please,Dark mode,",
    ].join("\n"));
    const [ev] = await db.insert(signalEvals).values({ workspaceId: ws.id, name: "t", rows: g.rows }).returning();
    expect(await runQueuedEval(ws, 30_000)).toBe("done");
    const [done] = await db.select().from(signalEvals).where(eq(signalEvals.id, ev!.id));
    const r = done!.result!;
    expect(r.topic).toMatchObject({ labeled: 5, correct: 4 });
    expect(r.topic.perTopic.find(t => t.name === "Dark mode")).toMatchObject({ tp: 0, fn: 1 });
    expect(r.sentiment).toEqual({ labeled: 4, correct: 4 });
    expect(r.sweep.find(x => x.placeMin === 0.6)!.precision).toBe(1);
    expect(await runQueuedEval(ws, 30_000)).toBeNull();
  });
});
