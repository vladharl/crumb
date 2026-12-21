import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, signals, signalAlertRules, signalAlerts, signalTopics, workspaces, workspaceUsers } from "@crumb/db";
import { checkRule, lgamma, poissonTail, runAlerts, spikeTest } from "@/lib/signals/spikes";

const made: string[] = [];
afterAll(async () => { for (const id of made) await db.delete(workspaces).where(eq(workspaces.id, id)); });

describe("spike math", () => {
  it("computes ln Γ and Poisson tails", () => {
    expect(lgamma(5)).toBeCloseTo(Math.log(24), 6);
    expect(lgamma(101)).toBeCloseTo(363.73937555556347, 6);
    expect(poissonTail(0, 3)).toBe(1);
    expect(poissonTail(1, 2)).toBeCloseTo(1 - Math.exp(-2), 7);
    // P(X >= 10 | 3): known value 0.0011025
    expect(poissonTail(10, 3)).toBeCloseTo(0.0011025, 6);
    // Large counts don't overflow.
    expect(poissonTail(1500, 1000)).toBeLessThan(1e-30);
    expect(poissonTail(1000, 1000)).toBeGreaterThan(0.4);
  });

  it("fires only on a real jump, with a floor for quiet topics", () => {
    // 28 days at ~1 an hour: 9 in an hour is a spike, 3 is not.
    expect(spikeTest(9, 672, 1, 672, "normal").fires).toBe(true);
    expect(spikeTest(3, 672, 1, 672, "normal").fires).toBe(false);
    // A topic with no history needs the minimum count.
    expect(spikeTest(4, 0, 1, 672, "normal").fires).toBe(false);
    expect(spikeTest(5, 0, 1, 672, "normal").fires).toBe(true);
    // Low sensitivity wants a bigger jump.
    expect(spikeTest(6, 672, 1, 672, "low").fires).toBe(false);
    expect(spikeTest(4, 672, 1, 672, "high").fires).toBe(false); // p = 0.019
    expect(spikeTest(5, 672, 1, 672, "high").fires).toBe(true);  // p = 0.0037
  });
});

describe("alert rules", () => {
  it("finds the spiking topic, sends once, and cools down", async () => {
    const [ws] = await db.insert(workspaces).values({ slug: `spk-${randomUUID().slice(0, 8)}`, name: "Spikes" }).returning();
    made.push(ws!.id);
    const [me] = await db.insert(workspaceUsers).values({ workspaceId: ws!.id, email: `pm-${randomUUID().slice(0, 6)}@example.com`, name: "Pat", initials: "P", role: "pm" }).returning();
    const [login, sync] = await db.insert(signalTopics).values([
      { workspaceId: ws!.id, name: "Login crashes" }, { workspaceId: ws!.id, name: "Slow sync" },
    ]).returning();
    const now = Date.now(), H = 3_600_000;
    const rows = [
      // Baseline: one login and one sync signal a day for 28 days.
      ...Array.from({ length: 28 }, (_, d) => ({ topicId: login!.id, at: now - (d + 1) * 24 * H, rating: 2 })),
      ...Array.from({ length: 28 }, (_, d) => ({ topicId: sync!.id, at: now - (d + 1) * 24 * H - 2 * H, rating: 3 })),
      // The last hour: 12 login crashes, 1 sync complaint.
      ...Array.from({ length: 12 }, (_, i) => ({ topicId: login!.id, at: now - i * 60_000, rating: 1 })),
      { topicId: sync!.id, at: now - 5 * 60_000, rating: 3 },
    ];
    await db.insert(signals).values(rows.map((r, i) => ({
      workspaceId: ws!.id, kind: "api", externalId: `s${i}`, body: `signal ${i}`, occurredAt: new Date(r.at), topicId: r.topicId, rating: r.rating,
    })));
    const config = { query: "", metric: "volume" as const, windowHours: 1 as const, sensitivity: "normal" as const, perTopic: true, recipients: [me!.id], slack: null, webhook: false };
    const [rule] = await db.insert(signalAlertRules).values({ workspaceId: ws!.id, name: "Topic spikes", config }).returning();

    const fired = await checkRule(rule!);
    expect(fired.map(f => f.topic)).toEqual(["Login crashes"]);
    expect(fired[0]!.observed).toBe(12);
    expect(fired[0]!.expected).toBe(0.5); // one a day is 0.04 an hour, floored at 0.5

    const r1 = await runAlerts();
    expect(r1.fired).toBeGreaterThanOrEqual(1);
    const mine = await db.select().from(signalAlerts).where(eq(signalAlerts.workspaceId, ws!.id));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ topicName: "Login crashes", observed: 12, metric: "volume" });
    expect(mine[0]!.sampleIds).toHaveLength(5);
    // The test email provider is stdout, which does not count as delivered.
    expect(mine[0]!.delivered.emails).toBe(0);

    // Five minutes later, nothing new: cooling down.
    await runAlerts(new Date(now + 5 * 60_000));
    expect(await db.select().from(signalAlerts).where(eq(signalAlerts.workspaceId, ws!.id))).toHaveLength(1);

    // A whole-slice rule on negative signals sees the same jump.
    const neg = { ...config, metric: "negative" as const, perTopic: false, recipients: [], webhook: true };
    const [rule2] = await db.insert(signalAlertRules).values({ workspaceId: ws!.id, name: "Unhappy", config: neg }).returning();
    const f2 = await checkRule(rule2!);
    expect(f2).toHaveLength(1);
    expect(f2[0]).toMatchObject({ topicId: null, observed: 12 });
  });
});
