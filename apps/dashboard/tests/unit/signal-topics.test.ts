import { afterAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, signals, signalTopics, signalTaxonomyVersions, workspaces } from "@crumb/db";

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

const { parseRead, parseTopicName } = await import("@/lib/ai/signals");
const { dot, greedyClusters, nearest, unit } = await import("@/lib/signals/cluster");
const { consumeAiUnits } = await import("@/lib/usage");
const { editTopic, createTopic } = await import("@/lib/signals/taxonomy");
const { processWorkspace, placeLoose } = await import("@/lib/signals/process");
const { topicTable } = await import("@/lib/signals/topic-query");
const { parseSignalScope } = await import("@/lib/signals/scope");

const made: string[] = [];
async function workspace() {
  const [ws] = await db.insert(workspaces).values({ slug: `top-${randomUUID().slice(0, 8)}`, name: "Topics", planId: "growth", subscriptionStatus: "active" }).returning();
  made.push(ws!.id);
  return ws!;
}
afterAll(async () => { for (const id of made) await db.delete(workspaces).where(eq(workspaces.id, id)); });

describe("topic math", () => {
  it("clusters close vectors and leaves stragglers out", () => {
    const a = unit([1, 0.1, 0]), b = unit([1, 0, 0.1]), c = unit([0.9, 0.1, 0.1]), far = unit([0, 0, 1]);
    const cl = greedyClusters([a, far, b, c], 0.9, 3);
    expect(cl).toHaveLength(1);
    expect(cl[0]!.members.sort()).toEqual([0, 2, 3]);
    expect(dot(cl[0]!.centroid, a)).toBeGreaterThan(0.9);
  });

  it("places a vector only above the floor", () => {
    const topics = [{ id: "x", centroid: unit([1, 0]) }, { id: "y", centroid: unit([0, 1]) }];
    expect(nearest(unit([0.9, 0.2]), topics, 0.6)?.id).toBe("x");
    expect(nearest(unit([1, 1]), topics, 0.8)).toBeNull();
  });

  it("parses the model's lines, keeping only ids it was given and topics it was told", () => {
    const raw = [
      "Here you go:",
      '1. {"i": 1, "s": -0.8, "a": [{"t": "login crashes", "s": -0.9}, {"t": "Made up", "s": 1}], "g": "It crashes"}',
      '{"i": 9, "s": 0.5}',
      '{"i": 2, "s": 3, "a": []}',
      '{"i": 2, "s": 0.4, "a": [], "g": ""}',
    ].join("\n");
    const out = parseRead(raw, ["a", "b"], ["Login crashes"]);
    expect(out).toEqual([
      { id: "a", sentiment: -0.8, aspects: [{ topic: "Login crashes", sentiment: -0.9 }], gist: "It crashes" },
      { id: "b", sentiment: 1, aspects: [], gist: null },
    ]);
  });

  it("parses a topic name and rejects junk", () => {
    expect(parseTopicName('Sure. {"name": "Login crashes.", "description": "Can\'t sign in"}')).toEqual({ name: "Login crashes", description: "Can't sign in" });
    expect(parseTopicName("no json")).toBeNull();
    expect(parseTopicName('{"name": ""}')).toBeNull();
  });
});

describe("AI allowance", () => {
  it("grants up to the cap, then nothing", async () => {
    // Background AI stops at 80% of the plan's 10,000.
    const ws = { ...(await workspace()), planId: "growth", subscriptionStatus: "active" };
    expect(await consumeAiUnits(ws, "signals_ai", 7_990)).toBe(7_990);
    expect(await consumeAiUnits(ws, "signals_ai", 30)).toBe(10);
    expect(await consumeAiUnits(ws, "signals_ai", 5)).toBe(0);
  });
});

describe("topic pipeline", () => {
  it("embeds, finds and names topics across languages, reads sentiment, then places new signals", async () => {
    const ws = await workspace();
    const texts = [
      ...Array.from({ length: 8 }, (_, i) => `App crash on start ${i}`),
      ...Array.from({ length: 6 }, (_, i) => `La aplicación se cierra ${i}`),
      ...Array.from({ length: 7 }, (_, i) => `Battery drains fast ${"x".repeat(i)}`),
      "Something else entirely",
    ];
    await db.insert(signals).values(texts.map((body, i) => ({
      workspaceId: ws.id, kind: "api", externalId: `t${i}`, body, occurredAt: new Date(Date.now() - i * 3_600_000), lang: /cierra/.test(body) ? "es" : "en",
    })));
    const r = await processWorkspace(ws, 30_000);
    expect(r.embedded).toBe(texts.length);
    expect(r.newTopics.sort()).toEqual(["Battery drain", "Crashes"]);
    const rows = await db.execute<{ body: string; name: string | null; sentiment: number | null; aspects: unknown; gist: string | null }>(sql`
      SELECT s.body, t.name, s.sentiment, s.aspects, s.gist FROM signals s LEFT JOIN signal_topics t ON t.id = s.topic_id WHERE s.workspace_id = ${ws.id}`);
    const of = (b: string) => rows.find(x => x.body.startsWith(b))!;
    expect(of("La aplicación").name).toBe("Crashes"); // Spanish joins the English cluster
    expect(of("La aplicación").gist).toBe("gist");
    expect(of("App crash").gist).toBeNull(); // English gets no gist
    expect(of("App crash").aspects).toEqual([{ t: expect.any(String), s: -0.9 }]);
    expect(of("Battery").name).toBe("Battery drain");
    expect(of("Something").name).toBeNull();

    // A new signal goes straight to its topic.
    await db.insert(signals).values({ workspaceId: ws.id, kind: "api", externalId: "late", body: "Absturz beim Start", occurredAt: new Date(), lang: "de" });
    const r2 = await processWorkspace(ws, 30_000);
    expect(r2.placed).toBe(1);

    const table = await topicTable(ws.id, parseSignalScope({ t: "7d", channel: "all" }));
    const crashes = table.rows.find(t => t.name === "Crashes")!;
    expect(crashes.cur).toBe(15);
    expect(crashes.sentiment).toBeLessThan(-0.5);
    expect(table.unsorted).toBe(1);
  });

  it("keeps a teammate's placement and edits the tree in versions", async () => {
    const ws = await workspace();
    const a = await createTopic(ws.id, { name: "Crashes", description: null, parentId: null, centroid: fakeVec("crash") }, null);
    const b = await createTopic(ws.id, { name: "Crash on login", description: null, parentId: null, centroid: fakeVec("crash login") }, null);
    const c = await createTopic(ws.id, { name: "Dark mode", description: null, parentId: null, centroid: fakeVec("dark mode") }, null);
    expect(await createTopic(ws.id, { name: "crashes", description: null, parentId: null, centroid: null }, null)).toMatchObject({ ok: false });

    await db.insert(signals).values([
      { workspaceId: ws.id, kind: "api", externalId: "1", body: "crash", occurredAt: new Date(), embedding: fakeVec("crash"), embeddedAt: new Date() },
      { workspaceId: ws.id, kind: "api", externalId: "2", body: "modo oscuro", occurredAt: new Date(), embedding: fakeVec("modo oscuro"), embeddedAt: new Date(),
        topicId: a.id!, topicSource: "human" },
    ]);
    expect(await placeLoose(ws.id)).toBe(1);
    const [human] = await db.select().from(signals).where(eq(signals.externalId, "2"));
    expect(human!.topicId).toBe(a.id); // never moved by the AI

    expect(await editTopic(ws.id, b.id!, { kind: "move", parentId: a.id! }, null)).toMatchObject({ ok: true });
    expect(await editTopic(ws.id, a.id!, { kind: "move", parentId: c.id! }, null)).toMatchObject({ ok: false }); // has a sub-topic
    expect(await editTopic(ws.id, c.id!, { kind: "rename", name: "Crash on login", description: null }, null)).toMatchObject({ ok: false });
    expect(await editTopic(ws.id, b.id!, { kind: "merge", intoId: c.id! }, null)).toMatchObject({ ok: true });
    expect(await editTopic(ws.id, a.id!, { kind: "retire" }, null)).toMatchObject({ ok: true });
    const left = await db.select().from(signals).where(eq(signals.workspaceId, ws.id));
    expect(left.every(s => s.topicId === null)).toBe(true);
    const versions = await db.select().from(signalTaxonomyVersions).where(eq(signalTaxonomyVersions.workspaceId, ws.id));
    expect(versions.map(v => v.version).sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5, 6]);
    const topics = await db.select().from(signalTopics).where(eq(signalTopics.workspaceId, ws.id));
    expect(topics.map(t => `${t.name}:${t.status}`).sort()).toEqual(["Crashes:retired", "Dark mode:active"]);
  });

  it("writes in batches and keeps what a teammate set before the AI got there", async () => {
    const ws = await workspace();
    const [mine] = await db.insert(signalTopics).values({ workspaceId: ws.id, name: "Mine" }).returning();
    await db.insert(signals).values(Array.from({ length: 70 }, (_, i) => ({
      workspaceId: ws.id, kind: "api", externalId: `b${i}`, body: i % 2 ? "the app crashes on launch" : "battery drains fast",
      occurredAt: new Date(), ...(i === 0 ? { topicId: mine!.id, topicSource: "human", sentiment: 0.5, sentimentSource: "human" } : {}),
    })));
    const r = await processWorkspace(ws);
    expect(r.embedded).toBe(70);
    expect(r.read).toBe(70);
    const rows = await db.select().from(signals).where(eq(signals.workspaceId, ws.id));
    expect(rows.every(x => x.embeddedAt && x.readAt && x.embedding?.length === 1024)).toBe(true);
    const first = rows.find(x => x.externalId === "b0")!;
    expect(first).toMatchObject({ topicId: mine!.id, topicSource: "human", sentiment: 0.5 });
    expect(rows.find(x => x.externalId === "b2")!.sentiment).toBeCloseTo(-0.7, 5);
  });
});
