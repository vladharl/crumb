import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import {
  db, accounts, accountUsers, deletionLog, inboundCaptures, items, replies, retentionRules, workspaces,
  signals, signalOutcomes,
} from "@crumb/db";

// Settings > Privacy and AI, end to end against Postgres: the AI off switch
// (consumeAi is the one gate), per-source AI, redaction before storage,
// retention rules and erasing one person. Skipped locally when no database
// answers; CI has one.

const h = vi.hoisted(() => ({ embedded: [] as string[] }));
vi.mock("@/lib/webhooks", () => ({ emitEvent: async () => {} }));
vi.mock("@/lib/notify/chat", () => ({ notifyWorkspaceChannel: async () => {} }));
vi.mock("@/lib/vendor-notify", () => ({ notifyNewSubmission: async () => {} }));
vi.mock("@/lib/ai/cluster", () => ({ clusterConfigured: () => false }));
vi.mock("@/lib/ai/auto-cluster", () => ({ autoClusterItem: async () => {} }));
vi.mock("@/lib/ai/triage", () => ({ triageConfigured: () => false, suggestTriage: async () => null, TRIAGE_MODEL: "test" }));
vi.mock("@/lib/ai/embeddings", () => ({
  EMBEDDINGS_MODEL: "test-embed",
  EMBEDDINGS_DIM: 1024,
  embeddingsConfigured: () => true,
  embedText: async (text: string) => { h.embedded.push(text); return null; },
}));

const { consumeAi } = await import("@/lib/usage");
const { createItem } = await import("@/lib/items/create");
const { sweepRetention } = await import("@/lib/privacy/retention");
const { deleteSubject, findSubject, subjectHash } = await import("@/lib/privacy/subject");
const { chatEndpoints } = await import("@/lib/ai/aistack");
const { runAiScoped } = await import("@/lib/ai/scope");

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("privacy and AI controls", () => {
  let wsId = "";
  let accountId = "";
  let personId = "";
  const email = `erase-${randomUUID().slice(0, 6)}@example.com`;

  beforeAll(async () => {
    vi.stubEnv("CRUMB_TIER", "cloud");
    const [ws] = await db.insert(workspaces)
      .values({ slug: `privacy-${randomUUID().slice(0, 8)}`, name: "Privacy test", planId: "team", subscriptionStatus: "active" })
      .returning({ id: workspaces.id });
    wsId = ws.id;
    const [acc] = await db.insert(accounts).values({ workspaceId: wsId, name: "Acme" }).returning({ id: accounts.id });
    accountId = acc.id;
    const [p] = await db.insert(accountUsers).values({ workspaceId: wsId, accountId, email, name: "Jo", initials: "JO" }).returning({ id: accountUsers.id });
    personId = p.id;
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (wsId) await db.delete(workspaces).where(eq(workspaces.id, wsId));
  });

  const make = (title: string, body: string, source: string | null = null) => createItem({
    workspaceId: wsId, accountId, accountName: "Acme", submitterId: personId, submitterName: "Jo",
    type: "bug", title, body, source,
  });

  it("consumeAi refuses every unit once AI is off, and reports the backup-server setting", async () => {
    await db.update(workspaces).set({ aiFallbackDisabled: true }).where(eq(workspaces.id, wsId));
    const on = await consumeAi({ id: wsId, planId: "team", subscriptionStatus: "active", trialEndsAt: null });
    expect(on).toMatchObject({ ok: true, scope: { noFallback: true, workspace: { id: wsId, route: "crumb" } } });
    await db.update(workspaces).set({ aiDisabled: true }).where(eq(workspaces.id, wsId));
    const off = await consumeAi({ id: wsId, planId: "team", subscriptionStatus: "active", trialEndsAt: null });
    expect(off.ok).toBe(false);
    await db.update(workspaces).set({ aiDisabled: false, aiFallbackDisabled: false }).where(eq(workspaces.id, wsId));
  });

  it("drops the backup AI server inside a no-fallback scope", async () => {
    vi.stubEnv("AISTACK_API_KEY", "k");
    vi.stubEnv("AISTACK_FALLBACK_BASE_URL", "https://backup.example");
    vi.stubEnv("AISTACK_FALLBACK_API_KEY", "k2");
    expect(chatEndpoints().map(e => e.name)).toEqual(["primary", "fallback"]);
    const inside = await runAiScoped({ noFallback: true }, async () => chatEndpoints().map(e => e.name));
    expect(inside).toEqual(["primary"]);
  });

  it("redacts card numbers before the item and its first message are saved", async () => {
    const it1 = await make("Charged twice on 4242 4242 4242 4242", "SSN 123-45-6789 is on file");
    expect(it1.title).toBe("Charged twice on [card number removed]");
    const [msg] = await db.select({ body: replies.body }).from(replies).where(eq(replies.itemId, it1.id));
    expect(msg.body).toBe("SSN [SSN removed] is on file");
  });

  it("skips AI for a source on the off list, and runs it for others", async () => {
    await db.update(workspaces).set({ aiOffSources: ["slack"] }).where(eq(workspaces.id, wsId));
    h.embedded.length = 0;
    await make("From slack", "", "slack");
    await make("From widget", "", null);
    await new Promise(r => setTimeout(r, 50));
    expect(h.embedded.some(t => t.startsWith("From slack"))).toBe(false);
    expect(h.embedded.some(t => t.startsWith("From widget"))).toBe(true);
    await db.update(workspaces).set({ aiOffSources: null }).where(eq(workspaces.id, wsId));
  });

  it("retention deletes old records by rule, a source rule winning over *", async () => {
    const old = await make("Old native", "");
    const oldSlack = await make("Old slack", "", "slack");
    const fresh = await make("Fresh native", "");
    const ago = (d: number) => new Date(Date.now() - d * 86_400_000);
    await db.update(items).set({ updatedAt: ago(40) }).where(eq(items.id, old.id));
    await db.update(items).set({ updatedAt: ago(40) }).where(eq(items.id, oldSlack.id));
    await db.insert(retentionRules).values([
      { workspaceId: wsId, kind: "feedback", source: "*", days: 30 },
      { workspaceId: wsId, kind: "feedback", source: "slack", days: 90 },
    ]);
    await sweepRetention();
    const left = (await db.select({ id: items.id }).from(items).where(eq(items.workspaceId, wsId))).map(r => r.id);
    expect(left).not.toContain(old.id);
    expect(left).toContain(oldSlack.id); // its own 90-day rule
    expect(left).toContain(fresh.id);
    const [entry] = await db.select().from(deletionLog).where(eq(deletionLog.workspaceId, wsId));
    expect(entry).toMatchObject({ reason: "retention", counts: { feedback: 1 } });
    await db.delete(retentionRules).where(eq(retentionRules.workspaceId, wsId));
  });

  it("retention deletes only captures past the workspace's own rule", async () => {
    const ago = (d: number) => new Date(Date.now() - d * 86_400_000);
    const [other] = await db.insert(workspaces)
      .values({ slug: `privacy-${randomUUID().slice(0, 8)}`, name: "No rules" }).returning({ id: workspaces.id });
    try {
      const cap = (workspaceId: string, subject: string, source: string, days: number) =>
        ({ workspaceId, subject, source, body: "x", createdAt: ago(days) });
      await db.insert(inboundCaptures).values([
        cap(wsId, "old email", "email", 31),
        cap(wsId, "recent email", "email", 29),
        cap(wsId, "slack inside its rule", "slack", 40),
        cap(wsId, "slack past its rule", "slack", 91),
        cap(other.id, "other workspace", "email", 400),
      ]);
      const subjects = async (ws: string) =>
        (await db.select({ s: inboundCaptures.subject }).from(inboundCaptures).where(eq(inboundCaptures.workspaceId, ws))).map(r => r.s).sort();

      // No rule: nothing goes, whatever its age.
      await sweepRetention();
      expect(await subjects(wsId)).toHaveLength(4);

      await db.insert(retentionRules).values([
        { workspaceId: wsId, kind: "captures", source: "*", days: 30 },
        { workspaceId: wsId, kind: "captures", source: "slack", days: 90 },
      ]);
      await sweepRetention();
      expect(await subjects(wsId)).toEqual(["recent email", "slack inside its rule"]);
      expect(await subjects(other.id)).toEqual(["other workspace"]);
      const logged = (await db.select({ counts: deletionLog.counts }).from(deletionLog).where(eq(deletionLog.workspaceId, wsId)))
        .filter(l => l.counts.captures);
      expect(logged).toEqual([{ counts: { captures: 1 } }, { counts: { captures: 1 } }]);
    } finally {
      await db.delete(retentionRules).where(eq(retentionRules.workspaceId, wsId));
      await db.delete(inboundCaptures).where(eq(inboundCaptures.workspaceId, wsId));
      await db.delete(workspaces).where(eq(workspaces.id, other.id));
    }
  });

  it("finds, then erases, everything about one person", async () => {
    await db.insert(inboundCaptures).values({ workspaceId: wsId, source: "email", fromEmail: email.toUpperCase(), fromName: "Jo", subject: "hi", body: "x" });
    // Signals: one uploaded with their email as author, one by someone else,
    // one mirrored from their request (goes with the request), and an outcome.
    const [req] = await db.select({ id: items.id }).from(items).where(eq(items.workspaceId, wsId)).limit(1);
    await db.insert(signals).values([
      { workspaceId: wsId, kind: "api", externalId: "s-mine", body: "slow export", author: email.toUpperCase(), occurredAt: new Date() },
      { workspaceId: wsId, kind: "api", externalId: "s-other", body: "love it", author: "someone@else.com", occurredAt: new Date() },
      { workspaceId: wsId, kind: "crumb", externalId: req.id, body: "mirrored", itemId: req.id, occurredAt: new Date() },
    ]);
    await db.insert(signalOutcomes).values({ workspaceId: wsId, person: email, outcome: "churn", occurredAt: new Date(), dedupeKey: `p:${email}:churn` });

    const before = await findSubject(wsId, email);
    expect(before.found).toBe(true);
    expect(before.requests).toBeGreaterThan(0);
    expect(before.captures).toBe(1);
    expect(before.signals).toBe(1);
    expect(before.outcomes).toBe(1);

    const r = await deleteSubject(wsId, email, {});
    expect(r.counts.people).toBe(1);
    expect(r.counts.captures).toBe(1);
    expect(r.counts.signals).toBe(1);
    expect(r.counts.outcomes).toBe(1);
    const after = await findSubject(wsId, email);
    expect(after.found).toBe(false);
    const left = await db.select({ ext: signals.externalId }).from(signals).where(eq(signals.workspaceId, wsId));
    expect(left.map(l => l.ext)).toEqual(["s-other"]);
    const logs = await db.select().from(deletionLog).where(eq(deletionLog.subjectHash, subjectHash(email)));
    expect(logs).toHaveLength(1);
    expect(JSON.stringify(logs[0])).not.toContain(email);
  });
});
