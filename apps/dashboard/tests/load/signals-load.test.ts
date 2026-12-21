import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, accounts, signalAlertRules, signalTopics, workspaces } from "@crumb/db";
import { upsertSignals } from "@/lib/signals/store";
import { listSignals, signalOptions, signalSummary } from "@/lib/signals/query";
import { topicTable } from "@/lib/signals/topic-query";
import { parseSignalScope } from "@/lib/signals/scope";
import { checkRule } from "@/lib/signals/spikes";
import { impactReport } from "@/lib/signals/impact";
import type { SignalRecord } from "@/lib/signals/types";

// Signals at volume. Opt-in, because it writes hundreds of thousands of rows:
//   CRUMB_LOAD_N=500000 DATABASE_URL=... pnpm test:load
// Seeds one workspace with N signals over 90 days (SQL, fast), then times the
// real code paths: a 10,000-row ingest through upsertSignals (the bulk API's
// limit) and every read the Signals pages and the cron make. Each read must
// finish under its budget. Prints a table to paste into the PR.

const ON = process.env.CRUMB_LOAD_TEST === "1";
const N = Number(process.env.CRUMB_LOAD_N ?? 200_000);
const BUDGET_MS = Number(process.env.CRUMB_LOAD_BUDGET_MS ?? 1500);
const timings: Array<[string, number]> = [];
let wsId = "";

async function time<T>(name: string, fn: () => Promise<T>, budget = BUDGET_MS): Promise<T> {
  const t = performance.now();
  const out = await fn();
  const ms = Math.round(performance.now() - t);
  timings.push([name, ms]);
  expect(ms, `${name} took ${ms} ms`).toBeLessThan(budget);
  return out;
}

afterAll(async () => {
  if (!ON) return;
  console.log(`\nSignals load test, ${N.toLocaleString("en-US")} signals\n${timings.map(([n, ms]) => `${n.padEnd(44)} ${String(ms).padStart(6)} ms`).join("\n")}`);
  if (wsId && process.env.CRUMB_LOAD_KEEP !== "1") await db.delete(workspaces).where(eq(workspaces.id, wsId));
}, 15 * 60_000);

describe.runIf(ON)("signals at volume", () => {
  it("seeds, ingests and reads within budget", { timeout: 30 * 60_000 }, async () => {
    const [ws] = await db.insert(workspaces).values({ slug: `load-${randomUUID().slice(0, 8)}`, name: "Load" }).returning();
    wsId = ws!.id;
    const topics = await db.insert(signalTopics).values(
      Array.from({ length: 40 }, (_, i) => ({ workspaceId: wsId, name: `Topic ${i}` })),
    ).returning({ id: signalTopics.id });
    await db.insert(accounts).values(Array.from({ length: 2000 }, (_, i) => ({ workspaceId: wsId, name: `Load account ${i}`, arrCents: 100_000 * (1 + (i % 50)) })));
    const ids = sql.raw(`ARRAY[${topics.map(t => `'${t.id}'::uuid`).join(",")}]`);

    await time(`seed ${N.toLocaleString("en-US")} rows (SQL)`, () => db.execute(sql`
      INSERT INTO signals (workspace_id, kind, external_id, body, occurred_at, channel, platform, app_version, rating, author, account_id, topic_id, topic_source, sentiment, embedded_at, read_at, lang)
      SELECT ${wsId}, (ARRAY['appstore','googleplay','testflight','reddit','x','api'])[1 + g % 6], 'L' || g,
             'Load signal ' || g || ' about ' || (g % 97), now() - (random() * interval '90 days'),
             CASE WHEN g % 6 = 2 THEN 'beta' ELSE 'production' END,
             (ARRAY['ios','android','web'])[1 + g % 3], '4.' || (g % 12) || '.0', 1 + g % 5,
             CASE WHEN g % 4 = 0 THEN 'user' || (g % 20000) || '@example.com' END,
             CASE WHEN g % 4 = 1 THEN (SELECT id FROM accounts WHERE workspace_id = ${wsId} ORDER BY id OFFSET (g % 2000) LIMIT 1) END,
             CASE WHEN g % 10 < 8 THEN (${ids})[1 + g % 40] END, 'ai', (random() * 2 - 1), now(), now(), 'en'
      FROM generate_series(1, ${N}) g`), 10 * 60_000);
    // Half the topic-sorted signals carry a sentiment per topic, as the AI read writes it.
    await db.execute(sql`UPDATE signals SET aspects = jsonb_build_array(jsonb_build_object('t', topic_id, 's', sentiment))
      WHERE workspace_id = ${wsId} AND topic_id IS NOT NULL AND external_id ~ '[02468]$'`);
    await db.execute(sql`ANALYZE signals`);

    const recs: SignalRecord[] = Array.from({ length: 10_000 }, (_, i) => ({
      externalId: `bulk-${i}`, body: `Bulk signal ${i}: the app crashes on login after the update`, occurredAt: new Date(Date.now() - i * 1000),
      rating: 1 + (i % 5), platform: "ios", appVersion: "4.12.0",
    }));
    const n = await time("ingest 10,000 records (upsertSignals)", () => upsertSignals(wsId, "api", null, recs), 15_000);
    expect(n).toBe(10_000);
    await time("re-ingest the same 10,000 (upsert)", () => upsertSignals(wsId, "api", null, recs), 20_000);

    for (const [label, q] of [["30 days, all", { t: "30d" }], ["90 days, iOS, low ratings", { t: "90d", platform: "ios", rating: "low" }], ["90 days, one topic", { t: "90d", topic: topics[3]!.id }]] as const) {
      const scope = parseSignalScope({ ...q, channel: "all" });
      await time(`summary: ${label}`, () => signalSummary(wsId, scope));
      await time(`list 50: ${label}`, () => listSignals(wsId, scope, 50));
      await time(`filter options: ${label}`, () => signalOptions(wsId, scope));
    }
    await time("topic table, 30 days", () => topicTable(wsId, parseSignalScope({ t: "30d", channel: "all" })));
    await time("topic table, 90 days", () => topicTable(wsId, parseSignalScope({ t: "90d", channel: "all" })));

    const [rule] = await db.insert(signalAlertRules).values({ workspaceId: wsId, name: "Load", config: {
      query: "", metric: "negative", windowHours: 1, sensitivity: "normal", perTopic: true, recipients: [], slack: null, webhook: false,
    } }).returning();
    await time("spike check, per topic", () => checkRule(rule!));
    await time("impact report, churn 90 days", () => impactReport(wsId, "churn", 90), 5000);

    const [{ n: backlog }] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM signals WHERE workspace_id = ${wsId} AND embedded_at IS NULL`) as unknown as [{ n: number }];
    expect(backlog).toBe(10_000);
    await time("find the AI backlog (next 64)", () => db.execute(sql`
      SELECT id FROM signals WHERE workspace_id = ${wsId} AND embedded_at IS NULL ORDER BY created_at LIMIT 64`), 200);
    await time("find the unread (next 20)", () => db.execute(sql`
      SELECT id FROM signals WHERE workspace_id = ${wsId} AND read_at IS NULL AND embedded_at IS NOT NULL ORDER BY created_at LIMIT 20`), 200);
  });
});
