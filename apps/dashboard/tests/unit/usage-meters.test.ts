import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, accounts, accountUsers, replaySessions, usageCounters, usageEvents, workspaces, type Workspace } from "@crumb/db";
import { sign } from "@/lib/jwt";

// The billing page's "This month": each meter equals what was stored, the
// background AI allowances show, a full meter refuses, and a workspace with
// unlimited_usage is never refused but still counted.
//
// Runs against Postgres (DATABASE_URL, migrated). Skipped locally without one.

const h = vi.hoisted(() => ({ embedded: 0 }));
vi.mock("@/lib/ai/embeddings", () => ({
  EMBEDDINGS_MODEL: "t", EMBEDDINGS_DIM: 1024, embeddingsConfigured: () => true,
  embedText: async () => { h.embedded++; return null; },
}));
vi.mock("@/lib/ai/triage", () => ({ triageConfigured: () => false, suggestTriage: async () => null, TRIAGE_MODEL: "t" }));
vi.mock("@/lib/ai/cluster", () => ({ clusterConfigured: () => false }));

const { consumeAi, consumeAiUnits, currentPeriod, getAiUsage, getUsageSummary, replayBytesCap, usageEventsCap } = await import("@/lib/usage");
const { recordChunk } = await import("@/lib/replay/ingest");
const { createItem } = await import("@/lib/items/create");
const { POST: track } = await import("@/app/api/v1/usage-events/route");

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("monthly usage meters", () => {
  const made: string[] = [];
  const make = async (v: Partial<typeof workspaces.$inferInsert> = {}): Promise<Workspace> => {
    const [ws] = await db.insert(workspaces).values({
      slug: `meter-${randomUUID().slice(0, 8)}`, name: "Meter", planId: "growth", subscriptionStatus: "active", sessionRecordEnabled: true, ...v,
    }).returning();
    made.push(ws!.id);
    return ws!;
  };
  const fill = (ws: Workspace, metric: string, count: number) =>
    db.insert(usageCounters).values({ workspaceId: ws.id, metric, period: currentPeriod(), count });
  const lines = async (ws: Workspace) => Object.fromEntries((await getUsageSummary(ws)).map(l => [l.metric, [l.used, l.cap]]));
  const chunk = (ws: Workspace, sequence: number, sessionToken = `t-${ws.id}`) => recordChunk({
    sessionToken, workspaceSlug: ws.slug, sequence,
    startedAt: new Date(), endedAt: new Date(), events: [{ type: 4, data: { href: "https://a.test" }, timestamp: Date.now() }],
  });
  const send = (ws: Workspace, n: number) => {
    const jwt = sign({ iss: ws.slug, sub: "pat@globex.test", account_name: "Globex", exp: Math.floor(Date.now() / 1000) + 300 }, ws.signingSecret);
    return track(new Request("http://localhost/api/v1/usage-events", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ events: Array.from({ length: n }, () => ({ name: "export" })) }),
    }));
  };

  beforeAll(() => { vi.stubEnv("CRUMB_TIER", "cloud"); });
  afterAll(async () => {
    vi.unstubAllEnvs();
    for (const id of made) await db.delete(workspaces).where(eq(workspaces.id, id));
  });

  it("counts recordings and events as stored, a retried chunk once, and keeps the count after a delete", async () => {
    const ws = await make();
    expect((await chunk(ws, 0)).ok).toBe(true);
    expect((await chunk(ws, 1)).ok).toBe(true);
    expect(await chunk(ws, 1)).toMatchObject({ ok: false, status: 409 });
    expect((await send(ws, 3)).status).toBe(202);
    expect((await send(ws, 2)).status).toBe(202);

    const [{ bytes }] = await db.select({ bytes: replaySessions.sizeBytes }).from(replaySessions).where(eq(replaySessions.workspaceId, ws.id));
    const stored = await db.select({ id: usageEvents.id }).from(usageEvents).where(eq(usageEvents.workspaceId, ws.id));
    expect(stored).toHaveLength(5);
    expect(bytes).toBeGreaterThan(0);
    expect(await lines(ws)).toEqual({ ai: [0, 10_000], replay_bytes: [bytes, 5_120 * 1024 * 1024], usage_events: [5, 2_000_000] });

    await db.delete(replaySessions).where(eq(replaySessions.workspaceId, ws.id));
    expect((await lines(ws)).replay_bytes![0]).toBe(bytes);
  });

  it("refuses each kind once its month is full", async () => {
    const ws = await make();
    await fill(ws, "ai", 10_000);
    await fill(ws, "replay_bytes", replayBytesCap(ws));
    await fill(ws, "usage_events", usageEventsCap(ws));
    expect((await consumeAi(ws)).ok).toBe(false);
    expect(await chunk(ws, 0)).toMatchObject({ ok: false, status: 429 });
    expect((await send(ws, 1)).status).toBe(429);
  });

  it("shows a background AI allowance once it is used", async () => {
    const ws = await make();
    await fill(ws, "agent_ai", 2);
    await fill(ws, "signals_ai", 7);
    expect(await lines(ws)).toMatchObject({ ai: [0, 10_000], agent_ai: [2, 10_000], signals_ai: [7, 250_000] });
    expect(await lines(ws)).not.toHaveProperty("autopilot_ai");
  });

  it("never refuses a workspace with unlimited usage, and still counts it", async () => {
    const ws = await make({ unlimitedUsage: true });
    await fill(ws, "ai", 10_000);
    await fill(ws, "signals_ai", 250_000);
    await fill(ws, "replay_bytes", replayBytesCap(ws));
    await fill(ws, "usage_events", usageEventsCap(ws));
    // As callers pass it: without the unlimited flag.
    const { id, planId, subscriptionStatus, trialEndsAt } = ws;
    expect((await consumeAi({ id, planId, subscriptionStatus, trialEndsAt })).ok).toBe(true);
    expect(await consumeAiUnits(ws, "signals_ai", 250_000, 30)).toBe(30);
    expect((await chunk(ws, 0)).ok).toBe(true);
    expect((await send(ws, 4)).status).toBe(202);
    const l = await lines(ws);
    expect(l).toMatchObject({ ai: [10_001, null], signals_ai: [250_030, null], usage_events: [2_000_004, null] });
    expect(l.replay_bytes![0]).toBeGreaterThan(replayBytesCap(ws));
    expect(await getAiUsage(ws)).toBeNull();
  });

  it("unlimited usage does not turn AI back on, or add a feature the plan lacks", async () => {
    expect((await consumeAi(await make({ unlimitedUsage: true, aiDisabled: true }))).ok).toBe(false);
    const free = await make({ unlimitedUsage: true, planId: "free", subscriptionStatus: null });
    expect((await consumeAi(free)).ok).toBe(false);
    expect(await getUsageSummary(free)).toEqual([]);
  });

  it("runs AI on a new request during the free trial, on the trial's allowance", async () => {
    const ws = await make({ planId: "free", subscriptionStatus: null, trialEndsAt: new Date(Date.now() + 86_400_000) });
    const [acc] = await db.insert(accounts).values({ workspaceId: ws.id, name: "Acme" }).returning();
    const [p] = await db.insert(accountUsers).values({ workspaceId: ws.id, accountId: acc!.id, email: "jo@acme.test", name: "Jo", initials: "JO" }).returning();
    h.embedded = 0;
    await createItem({ workspaceId: ws.id, accountId: acc!.id, accountName: "Acme", submitterId: p!.id, submitterName: "Jo", type: "bug", title: "Export is empty", body: "", source: "widget" });
    await vi.waitFor(() => expect(h.embedded).toBe(1));
    expect(await lines(ws)).toMatchObject({ ai: [1, 300] });
  });
});
