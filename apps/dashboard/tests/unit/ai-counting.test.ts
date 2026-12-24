import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  accounts, accountUsers, changelogEntries, db, fixRuns, inboundCaptures, initiatives, items, productAreas, replaySessions, signals, statusEvents, usageCounters, workspaces, workspaceUsers, type Workspace,
} from "@crumb/db";
import { withPerms } from "./_perms";
import type { SessionUser } from "@/lib/auth";

// What each thing a customer would name adds to the month's AI actions, from
// the real entry point down to the counter. Only the model, GitHub and the
// session are stand-ins, and every model call is noted in h.calls, so a test
// also shows that the work ran and was not merely left uncounted.
//
// Runs against Postgres (DATABASE_URL, migrated). Skipped locally without one.

const h = vi.hoisted(() => ({ calls: [] as string[], vec: 0, session: null as unknown, units: 1, relevance: 0.9, confidence: 0.2, fix: "fix" as "fix" | "people" }));
const called = (name: string) => { h.calls.push(name); };
vi.mock("@/lib/server", () => ({ getActiveSession: async () => h.session }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/webhooks", () => ({ emitEvent: async () => undefined }));
vi.mock("@/lib/notify/chat", () => ({ notifyWorkspaceChannel: async () => undefined }));
vi.mock("@/lib/vendor-notify", async (orig) => ({ ...(await orig<object>()), notifyNewSubmission: async () => undefined }));
vi.mock("@/lib/ai/triage", () => ({ triageConfigured: () => true, TRIAGE_MODEL: "t", suggestTriage: async () => { called("triage"); return null; } }));
vi.mock("@/lib/ai/cluster", () => ({ clusterConfigured: () => true, CLUSTER_MODEL: "t", suggestInitiative: async () => { called("match"); return null; } }));
vi.mock("@/lib/ai/embeddings", () => ({
  EMBEDDINGS_MODEL: "t", EMBEDDINGS_DIM: 1024, embeddingsConfigured: () => true,
  // Each text far from every other, so nothing reads as a duplicate.
  embedText: async () => { called("embed"); const at = h.vec++ % 1024; return Array.from({ length: 1024 }, (_, i) => (i === at ? 1 : 0)); }, embedBatch: async (t: string[]) => {
    called("embed batch");
    return t.map(() => { const at = h.vec++ % 1024; return Array.from({ length: 1024 }, (_, i) => (i === at ? 1 : 0)); });
  },
}));
vi.mock("@/lib/ai/match-account", () => ({
  matchAccountConfigured: () => true, MATCH_ACCOUNT_MODEL: "t",
  suggestAccount: async () => { called("account"); return { accountId: null, accountName: "Globex", confidence: 0.9 }; },
}));
vi.mock("@/lib/ai/extract-feedback", () => ({
  extractConfigured: () => true, EXTRACT_MODEL: "t",
  extractFeedback: async () => {
    called("extract");
    return Array.from({ length: h.units }, (_, i) => ({ title: `Unit ${i}`, body: "b", type: "bug", severity: null, tags: [], relevance: h.relevance, confidence: h.confidence }));
  },
}));
vi.mock("@/lib/ai/transcribe", () => ({ transcribeConfigured: () => true, transcribeAudio: async () => { called("transcribe"); return "The export is empty"; } }));
vi.mock("@/lib/ai/voice-ticket", () => ({ draftFromVoice: async () => { called("draft"); return { type: "bug", title: "Export is empty", body: "The export is empty" }; } }));
vi.mock("@/lib/ai/line", () => ({ lineAgentConfigured: () => true, decideTurn: async () => { called("line"); return null; } }));
vi.mock("@/lib/ai/summarize", async (orig) => ({ ...(await orig<object>()), summarizeRequests: async () => { called("summary"); return { summary: "s", points: [{ text: "p", cites: ["FB-1"] }] }; } }));
vi.mock("@/lib/ai/aistack", async (orig) => ({ ...(await orig<object>()), aistackConfigured: () => true, aistackChat: async () => { called("chat"); return "Exports, mostly."; } }));
vi.mock("@/lib/ai/reply", async (orig) => ({ ...(await orig<object>()), replyConfigured: () => true, draftReply: async () => { called("reply"); return { draft: "Hi", reason: "", confidence: 1 }; } }));
vi.mock("@/lib/ai/agent", () => ({ AGENT_MODEL: "t", agentAiConfigured: () => true, agentAsk: async () => null }));
vi.mock("@/lib/ai/product-map", async (orig) => ({ ...(await orig<object>()), placeRequests: async () => { called("place"); return new Map(); } }));
vi.mock("@/lib/ai/signals", async (orig) => ({
  ...(await orig<object>()), signalsAiConfigured: () => true, nameTopic: async () => null,
  readSignals: async (b: Array<{ id: string }>) => { called("read batch"); return b.map((x) => ({ id: x.id, sentiment: 0, aspects: [], gist: null })); },
}));
vi.mock("@/lib/ai/fix", () => ({ FIX_MODEL: "t", fixConfigured: () => true, fixChat: async () => null }));
vi.mock("@/lib/fix/repo", async (orig) => ({ ...(await orig<object>()), checkRepo: async () => ({ ok: true, isPublic: true, ship: false }), loadRepo: async () => [] }));
vi.mock("@/lib/fix/write", async (orig) => ({
  ...(await orig<object>()),
  writeFix: async () => {
    called("fix");
    return h.fix === "people" ? { kind: "people", why: "unsure", detail: "Not sure." }
      : { kind: "fix", summary: "s", patch: { diff: "+++ b/a.ts\n", changed: 2 }, test: { diff: "t" } };
  },
}));

const { AI_METRICS, currentPeriod, getUsageSummary } = await import("@/lib/usage");
const { composeItem } = await import("@/lib/compose");
const { createItem } = await import("@/lib/items/create");
const { createInboundCapture } = await import("@/lib/captures");
const { createItemFromCapture } = await import("@/app/(app)/captures/actions");
const { ingestRecord } = await import("@/lib/feedback/ingest");
const { draftVoiceNote } = await import("@/lib/voice");
const { openConversation, customerSays } = await import("@/lib/line/engine");
const { refreshSummary } = await import("@/lib/summaries");
const { askFeedback } = await import("@/lib/ai/ask");
const { draftReplyAction, suggestExternalTicket, translateItem } = await import("@/app/(app)/thread/[shortId]/actions");
const { clusterItems } = await import("@/app/(app)/initiatives/actions");
const { draftFromShipped } = await import("@/app/(app)/changelog/actions");
const { POST: summarizeRecording } = await import("@/ee/app/api/v1/replay-sessions/[id]/summary/route");
const { runWorkspace } = await import("@/lib/agent/heartbeat");
const { processWorkspace } = await import("@/lib/signals/process");
const { startFix, latestFix } = await import("@/lib/fix/run");

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("what one thing adds to the month's AI actions", () => {
  const made: string[] = [];
  let admin: SessionUser;

  const make = async (v: Partial<typeof workspaces.$inferInsert> = {}): Promise<Workspace> => {
    const [ws] = await db.insert(workspaces).values({
      slug: `count-${randomUUID().slice(0, 8)}`, name: "Count", planId: "growth", subscriptionStatus: "active",
      githubAppInstallId: `9${Date.now()}${made.length}`, githubDefaultRepo: "acme/app", ...v,
    }).returning();
    made.push(ws!.id);
    const [u] = await db.insert(workspaceUsers).values({ workspaceId: ws!.id, email: `a@${ws!.slug}.test`, name: "Ada", initials: "A", role: "admin" }).returning();
    admin = withPerms(u!) as unknown as SessionUser;
    h.session = { workspace: ws, user: admin };
    await db.insert(initiatives).values({ workspaceId: ws!.id, seq: 1, shortId: "IN-1", name: "Exports", status: "planned", color: "blue" } as typeof initiatives.$inferInsert);
    return ws!;
  };
  const fill = (ws: Workspace, count: number) => db.insert(usageCounters).values({ workspaceId: ws.id, metric: "ai", period: currentPeriod(), count });
  const counted = async (ws: Workspace) => {
    const rows = await db.select({ m: usageCounters.metric, n: usageCounters.count }).from(usageCounters).where(eq(usageCounters.workspaceId, ws.id));
    return Object.fromEntries(rows.filter((r) => (AI_METRICS as readonly string[]).includes(r.m)).map((r) => [r.m, r.n]));
  };
  // Enrichment runs after the request is saved. Wait until it stops moving.
  const quiet = async () => {
    for (let last = -1; last !== h.calls.length;) { last = h.calls.length; await new Promise((r) => setTimeout(r, 150)); }
    return [...h.calls].sort();
  };
  const request = (ws: Workspace, over: Record<string, unknown> = {}) =>
    composeItem({ workspaceId: ws.id, workspace: ws, accountName: "Globex", submitterEmail: "pat@globex.test", type: "bug", title: "Export is empty", ...over });
  const ticket = (n = 1) => ({ externalId: `T-${n}`, authorEmail: "pat@globex.test", authorName: "Pat", subject: "Export", text: "It is empty", url: null, occurredAt: null, accountName: "Globex" });

  beforeAll(() => { vi.stubEnv("CRUMB_TIER", "cloud"); });
  beforeEach(() => { Object.assign(h, { calls: [], units: 1, relevance: 0.9, confidence: 0.2, fix: "fix" }); });
  afterAll(async () => {
    vi.unstubAllEnvs();
    if (made.length) {
      await db.delete(items).where(inArray(items.workspaceId, made));
      await db.delete(workspaces).where(inArray(workspaces.id, made));
    }
  });

  it("a new request: 1, read and matched to the roadmap", async () => {
    const ws = await make();
    expect((await request(ws)).ok).toBe(true);
    expect(await quiet()).toEqual(["embed", "match", "triage"]);
    expect(await counted(ws)).toEqual({ ai: 1 });
  });

  it("AI off for a source: the buttons a teammate presses refuse its requests too", async () => {
    const ws = await make({ aiOffSources: ["zendesk"], linearAccessToken: "t", linearTeamId: "T" });
    const mk = async (title: string, source: string | null) => {
      const r = await request(ws, { title });
      if (!r.ok) throw new Error("not made");
      const [row] = await db.update(items).set({ source }).where(and(eq(items.workspaceId, ws.id), eq(items.shortId, r.shortId))).returning();
      return row!;
    };
    const off = await mk("From Zendesk", "zendesk");
    const on = await mk("From the widget", null);
    await quiet();
    h.calls.length = 0;

    const refused = { ok: false, error: "ai_off_source" };
    expect(await draftReplyAction(off.shortId)).toEqual(refused);
    expect(await translateItem(off.shortId)).toEqual(refused);
    expect(await suggestExternalTicket(off.shortId, "linear")).toEqual(refused);
    expect(await startFix(ws, admin, off.shortId, null)).toEqual(refused);
    const [rec] = await db.insert(replaySessions).values({ workspaceId: ws.id, sessionToken: randomUUID(), itemId: off.id }).returning();
    const res = await summarizeRecording(new Request("http://localhost/x"), { params: Promise.resolve({ id: rec!.id }) });
    expect([res.status, await res.json()]).toEqual([403, { error: "ai_off_source" }]);
    expect(await clusterItems([off.id])).toMatchObject({ ok: true, suggested: 0, skipped: 1 });
    expect(h.calls).toEqual([]);

    // The other sources still work, also next to one that is off.
    expect(await draftReplyAction(on.shortId)).toMatchObject({ ok: true });
    await clusterItems([off.id, on.id]);
    expect(h.calls).toEqual(["reply", "match"]);

    // Release notes: the AI's text, then a plain line for what it may not read.
    await db.update(items).set({ status: "shipped" }).where(inArray(items.id, [off.id, on.id]));
    await db.insert(statusEvents).values([off, on].map((i) => ({ itemId: i.id, fromStatus: "new" as const, toStatus: "shipped" as const })));
    expect(await draftFromShipped()).toMatchObject({ ok: true });
    const [entry] = await db.select().from(changelogEntries).where(eq(changelogEntries.workspaceId, ws.id));
    expect(entry!.body).toMatch(/- From Zendesk$/);
    expect(entry!.body).not.toContain("From the widget");
  });

  it("the month's last action still covers all of its request, and the next one gets nothing", async () => {
    const ws = await make({ planId: "free", subscriptionStatus: null });
    await fill(ws, 49);
    await request(ws);
    expect(await quiet()).toEqual(["embed", "match", "triage"]);
    expect(await counted(ws)).toEqual({ ai: 50 });
    h.calls.length = 0;
    expect((await request(ws, { title: "Saved all the same" })).ok).toBe(true);
    expect(await quiet()).toEqual([]);
    expect(await counted(ws)).toEqual({ ai: 50 });
  });

  it("an email or capture: 1, before and after a teammate accepts it", async () => {
    const ws = await make();
    const id = await createInboundCapture(ws, { source: "email", fromEmail: "pat@globex.test", fromName: "Pat", subject: "Export", body: "It is empty" });
    expect(await counted(ws)).toEqual({ ai: 1 });
    expect(await createItemFromCapture({ captureId: id!, accountName: "Globex", submitterEmail: "pat@globex.test", type: "bug", title: "Export" })).toMatchObject({ ok: true });
    expect(await quiet()).toEqual(["account", "embed", "match", "triage"]);
    expect(await counted(ws)).toEqual({ ai: 1 });
  });

  it("a synced ticket: 1, however many requests are in it, filed by Crumb or by a teammate", async () => {
    const ws = await make();
    Object.assign(h, { units: 3, confidence: 0.99 });
    expect(await ingestRecord(ws, "zendesk", ticket(1))).toMatchObject({ promoted: 3 });
    await quiet();
    expect(await counted(ws)).toEqual({ autopilot_ai: 1 });

    Object.assign(h, { units: 1, confidence: 0.2 });
    expect(await ingestRecord(ws, "zendesk", ticket(2))).toMatchObject({ held: 1 });
    const [cap] = await db.select().from(inboundCaptures).where(sql`${inboundCaptures.workspaceId} = ${ws.id} and ${inboundCaptures.status} = 'pending'`);
    expect(await createItemFromCapture({ captureId: cap!.id, accountName: "Globex", submitterEmail: "pat@globex.test", type: "bug", title: "Export" })).toMatchObject({ ok: true });
    await quiet();
    expect(await counted(ws)).toEqual({ autopilot_ai: 2 });
  });

  it("a ticket that came in unread counts when a teammate accepts it", async () => {
    const ws = await make({ planId: "team" });
    await fill(ws, 1_600); // connected sources stop at 80%
    expect(await ingestRecord(ws, "zendesk", ticket())).toMatchObject({ held: 1 });
    expect(await counted(ws)).toEqual({ ai: 1_600 });
    const [cap] = await db.select().from(inboundCaptures).where(eq(inboundCaptures.workspaceId, ws.id));
    await createItemFromCapture({ captureId: cap!.id, accountName: "Globex", submitterEmail: "pat@globex.test", type: "bug", title: "Export" });
    await quiet();
    expect(await counted(ws)).toEqual({ ai: 1_601 });
  });

  it("a voice note: 1, the request it becomes included", async () => {
    const ws = await make();
    expect(await draftVoiceNote(ws, Buffer.from("a"), "audio/webm", "a.webm")).toMatchObject({ ok: true });
    expect(await counted(ws)).toEqual({ ai: 1 });
    const [acct] = await db.insert(accounts).values({ workspaceId: ws.id, name: "Globex" }).returning();
    const [u] = await db.insert(accountUsers).values({ workspaceId: ws.id, accountId: acct!.id, email: "pat@globex.test", name: "Pat", initials: "P" }).returning();
    const send = () => createItem({
      workspaceId: ws.id, workspace: ws, accountId: acct!.id, accountName: "Globex", submitterId: u!.id, submitterName: "Pat",
      type: "bug", title: "Export is empty", body: "", source: "widget", context: { voice: "transcribed" },
    });
    await send();
    expect(await quiet()).toEqual(["draft", "embed", "match", "transcribe", "triage"]);
    expect(await counted(ws)).toEqual({ ai: 1 });
    // Says it was a voice note, but Crumb never drafted one.
    await send();
    await quiet();
    expect(await counted(ws)).toEqual({ ai: 2 });
  });

  it("a chat assistant answer: 1 of its own kind, and none on Free", async () => {
    const chat = async (ws: Workspace) => {
      const { conversation } = await openConversation(ws, "web");
      await customerSays(ws, conversation, "The export button does nothing when I press it");
      return (await quiet()).filter((c) => c === "line").length;
    };
    const ws = await make({ planId: "team" });
    expect(await chat(ws)).toBe(1);
    expect((await counted(ws)).line_ai).toBe(1);
    h.calls.length = 0;
    const free = await make({ planId: "free", subscriptionStatus: null });
    expect(await chat(free)).toBe(0);
    expect((await counted(free)).line_ai).toBeUndefined();
  });

  it("a summary: 1, and one the page starts by itself stops at 80%", async () => {
    const ws = await make({ planId: "team" });
    const r = await request(ws);
    if (!r.ok) throw new Error(r.error);
    await quiet();
    expect(await refreshSummary(ws, admin.id, "account", r.accountId)).toMatchObject({ ok: true });
    expect(await counted(ws)).toEqual({ ai: 2 });
    await db.update(usageCounters).set({ count: 1_600 }).where(eq(usageCounters.workspaceId, ws.id));
    expect(await refreshSummary(ws, admin.id, "account", r.accountId, true)).toMatchObject({ ok: false });
    expect(await refreshSummary(ws, admin.id, "account", r.accountId)).toMatchObject({ ok: true });
    expect(await counted(ws)).toEqual({ ai: 1_601 });
  });

  it("a reply draft and an Ask: 1 each, up to the last action", async () => {
    const ws = await make({ planId: "team" });
    const r = await request(ws);
    if (!r.ok) throw new Error(r.error);
    await quiet();
    expect(await draftReplyAction(r.shortId)).toMatchObject({ ok: true });
    expect(await counted(ws)).toEqual({ ai: 2 });
    expect(await askFeedback(ws, "What do customers want around exports?", admin.id)).toMatchObject({ ok: true });
    expect(await counted(ws)).toEqual({ ai: 3 });
    await db.update(usageCounters).set({ count: 2_000 }).where(eq(usageCounters.workspaceId, ws.id));
    h.calls.length = 0;
    expect(await draftReplyAction(r.shortId)).toEqual({ ok: false, error: "ai_cap_reached" });
    expect(await askFeedback(ws, "And imports?", admin.id)).toEqual({ ok: false, error: "ai_cap_reached" });
    expect(await quiet()).toEqual([]);
  });

  it("a run of the background reviewer: 1, however many requests it looks at, none when there is nothing to look at", async () => {
    const ws = await make({ planId: "team" });
    await runWorkspace(ws, Date.now() + 10_000);
    expect(await counted(ws)).toEqual({});
    const [top] = await db.insert(productAreas).values({ workspaceId: ws.id, name: "Data" } as typeof productAreas.$inferInsert).returning();
    await db.insert(productAreas).values({ workspaceId: ws.id, name: "Exports", parentId: top!.id } as typeof productAreas.$inferInsert);
    for (const t of ["One", "Two", "Three"]) await request(ws, { title: t });
    await quiet();
    await db.update(items).set({ createdAt: new Date(Date.now() - 5 * 60_000) }).where(eq(items.workspaceId, ws.id));
    expect(await runWorkspace(ws, Date.now() + 10_000)).toMatchObject({ looked: expect.any(Number), stopped: null });
    expect(h.calls).toContain("place");
    expect(await counted(ws)).toEqual({ ai: 3, agent_ai: 1 });
  });

  it("reviews: 1 for each 64 sorted and each 20 read", async () => {
    const ws = await make({ planId: "team" });
    await db.insert(signals).values(Array.from({ length: 65 }, (_, i) => ({ workspaceId: ws.id, kind: "api", externalId: `s${i}`, body: `Review ${i}`, occurredAt: new Date(), lang: "en" })));
    expect(await processWorkspace(ws, 20_000)).toMatchObject({ embedded: 65, read: 65 });
    expect((await quiet()).length).toBe(2 + 4);
    expect(await counted(ws)).toEqual({ signals_ai: 6 });
  });

  describe("a code fix", () => {
    const click = async (ws: Workspace, auto = false) => {
      const r = await request(ws, { title: `Fix ${randomUUID()}` });
      if (!r.ok) throw new Error(r.error);
      await quiet();
      const started = await startFix(ws, admin, r.shortId, null, auto);
      if (started.ok) await vi.waitFor(async () => expect((await latestFix(r.itemId))!.status).not.toBe("writing"), { timeout: 5_000 });
      return { ...r, started };
    };

    it("20 for a tested draft, 1 for one handed to a person, 0 for a second click", async () => {
      const ws = await make({ planId: "team" });
      const a = await click(ws);
      expect(a.started).toEqual({ ok: true });
      expect((await latestFix(a.itemId))!.status).toBe("held");
      expect((await counted(ws)).fix_ai).toBe(20);
      expect(await startFix(ws, admin, a.shortId, null)).toEqual({ ok: false, error: "fix_running" });
      expect((await counted(ws)).fix_ai).toBe(20);
      h.fix = "people";
      await click(ws);
      expect((await counted(ws)).fix_ai).toBe(21);
      // The billing page: one number, with fixes on their own line.
      const [ai] = await getUsageSummary(ws);
      expect(ai).toMatchObject({ used: 23, cap: 2_000 });
      expect(ai!.parts!.find((p) => p.metric === "fix_ai")).toEqual({ metric: "fix_ai", used: 21 });
    });

    it("starts from a click on Team, from the rules only on Growth, never on Free", async () => {
      const free = await make({ planId: "free", subscriptionStatus: null });
      expect((await click(free)).started).toEqual({ ok: false, error: "not_entitled" });
      const team = await make({ planId: "team" });
      expect((await click(team, true)).started).toEqual({ ok: false, error: "not_entitled" });
      expect((await click(team)).started).toEqual({ ok: true });
      const growth = await make();
      expect((await click(growth, true)).started).toEqual({ ok: true });
      expect((await db.select().from(fixRuns).where(inArray(fixRuns.workspaceId, [free.id, team.id, growth.id]))).length).toBe(2);
    });

    it("doesn't start without room for a whole draft", async () => {
      const ws = await make({ planId: "team" });
      await fill(ws, 1_981);
      expect((await click(ws)).started).toEqual({ ok: false, error: "ai_cap_reached" }); // 18 left after its request
      expect((await counted(ws)).fix_ai).toBeUndefined();
    });
  });
});
