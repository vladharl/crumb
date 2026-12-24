import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, signals, workspaces } from "@crumb/db";

// Sorting new feedback waits behind people's AI work, so a run can outlast the
// next one's start. The second one must not sort the same batch again.
const h = vi.hoisted(() => ({ calls: 0, open: () => {} }));
vi.mock("@/lib/signals/process", () => ({
  signalsAiReady: () => true,
  processWorkspace: () => { h.calls++; return new Promise(r => { h.open = () => r({}); }); },
}));
vi.mock("@/lib/signals/eval", () => ({ runQueuedEval: async () => null }));
vi.mock("@/lib/signals/spikes", () => ({ runAlerts: async () => null }));
vi.mock("@/lib/signals/store", () => ({ mirrorItems: async () => 0 }));
vi.mock("@/lib/signals/sync", () => ({ sourceDue: () => false, syncSignalSource: async () => ({}) }));

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("signals cron (db)", () => {
  let id = "";
  beforeAll(async () => {
    vi.stubEnv("CRUMB_INTERNAL_SWEEP_SECRET", "s3cret");
    // Any other workspace's rows in a shared test database wait: this one is the only due one.
    id = (await db.insert(workspaces).values({ slug: `cron-${randomUUID().slice(0, 8)}`, name: "C" }).returning())[0]!.id;
    await db.insert(signals).values({ workspaceId: id, kind: "api", externalId: "1", body: "Hi", occurredAt: new Date(0), createdAt: new Date(0) });
  });
  afterAll(async () => { vi.unstubAllEnvs(); if (id) await db.delete(workspaces).where(eq(workspaces.id, id)); });

  it("leaves the AI part to a run that's still going, then takes it again", async () => {
    const { POST } = await import("@/app/api/v1/internal/signals/route");
    const run = () => POST(new Request("http://x", { method: "POST", headers: { "x-crumb-sweep-secret": "s3cret" } }));
    const first = run();
    await vi.waitFor(() => expect(h.calls).toBe(1));
    expect((await (await run()).json()).ai).toEqual([]);
    expect(h.calls).toBe(1);
    const release = setInterval(() => h.open(), 5);
    expect((await (await first).json()).ai.length).toBeGreaterThan(0);
    const before = h.calls;
    await run();
    clearInterval(release);
    expect(h.calls).toBeGreaterThan(before);
  });
});
