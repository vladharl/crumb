import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { db, inboundCaptures, workspaces } from "@crumb/db";

// What stays of a pulled record that holds no request. Zendesk's Developer
// Terms (3.6) ask for the minimum, so a ticket leaves only its id behind.
// Runs against Postgres (DATABASE_URL, migrated). Skipped locally without one.

const h = vi.hoisted(() => ({ units: [] as object[], accountAsked: 0, extracted: 0 }));
vi.mock("@/lib/webhooks", () => ({ emitEvent: async () => undefined }));
vi.mock("@/lib/ai/embeddings", () => ({ EMBEDDINGS_MODEL: "t", EMBEDDINGS_DIM: 1024, embeddingsConfigured: () => false }));
vi.mock("@/lib/ai/match-account", () => ({
  matchAccountConfigured: () => true, MATCH_ACCOUNT_MODEL: "t", suggestAccount: async () => { h.accountAsked++; return null; },
}));
vi.mock("@/lib/ai/extract-feedback", () => ({
  extractConfigured: () => true, EXTRACT_MODEL: "t", extractFeedback: async () => { h.extracted++; return h.units; },
}));
const { ingestRecord } = await import("@/lib/feedback/ingest");

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const made: string[] = [];
beforeAll(() => { vi.stubEnv("CRUMB_TIER", "cloud"); });
afterAll(async () => { vi.unstubAllEnvs(); if (made.length) await db.delete(workspaces).where(inArray(workspaces.id, made)); });

async function pull(source: "zendesk" | "intercom", units: object[]) {
  const [ws] = await db.insert(workspaces)
    .values({ slug: `dropped-${randomUUID().slice(0, 8)}`, name: "Dropped", planId: "growth", subscriptionStatus: "active" }).returning();
  made.push(ws!.id);
  Object.assign(h, { units, accountAsked: 0, extracted: 0 });
  const record = {
    externalId: "42", authorEmail: "maya@globex.test", authorName: "Maya", subject: "My invoice", text: "Where is my invoice?",
    url: "https://acme.zendesk.com/agent/tickets/42", occurredAt: new Date(), raw: { status: "open" },
  };
  const first = await ingestRecord(ws!, source, record);
  const again = await ingestRecord(ws!, source, record);
  return { first, again, rows: await db.select().from(inboundCaptures).where(eq(inboundCaptures.workspaceId, ws!.id)) };
}
const unit = (relevance: number) => ({ title: "Invoice", body: "Maya asks for an invoice", type: "bug", severity: null, tags: [], relevance, confidence: 0.2 });

describe.skipIf(!reachable && !process.env.CI)("a pulled record without a request", () => {
  it.each([["no request in it", []], ["only something irrelevant in it", [unit(0)]]])("a Zendesk ticket with %s leaves only its id, and isn't read again", async (_, units) => {
    const { first, again, rows } = await pull("zendesk", units);
    expect(first).toMatchObject({ dropped: 1 });
    expect(again).toMatchObject({ skipped: 1 });
    expect(h).toMatchObject({ extracted: 1, accountAsked: 0 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      externalId: "42#0", status: "dismissed", body: "", subject: null, fromEmail: null, fromName: null,
      rawMeta: null, suggestedAccountId: null, suggestedAccountName: null,
    });
    expect(JSON.stringify(rows[0])).not.toMatch(/maya|globex|invoice/i);
  });

  it("a Zendesk ticket that may hold a request still waits with its text", async () => {
    const { rows } = await pull("zendesk", [unit(0.9)]);
    expect(rows[0]).toMatchObject({ status: "pending", body: "Maya asks for an invoice", fromEmail: "maya@globex.test" });
  });

  it("other sources keep their dismissed record as before", async () => {
    const { rows } = await pull("intercom", []);
    expect(rows[0]).toMatchObject({ status: "dismissed", body: "Where is my invoice?", fromEmail: "maya@globex.test" });
  });
});
