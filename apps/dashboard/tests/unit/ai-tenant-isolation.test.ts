import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, accounts, accountUsers, itemEmbeddings, items, workspaces, workspaceUsers, type Workspace } from "@crumb/db";

// A merchant must never get another merchant's data out of the model. Two
// workspaces: B holds a secret in an item that sits closest to the question
// in vector space. Everything A can ask the model for runs with a stubbed
// model that records each prompt; no prompt may carry B's secret, and A
// naming one of B's ids gets "Not found" with no model call at all.

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const made: string[] = [];
const SECRET = "ZZ-GLOBEX-SECRET-7731";
const DIM = 1024;
const prompts: string[] = [];
const vec = (hot: number) => Array.from({ length: DIM }, (_, i) => (i === hot ? 1 : 0));

beforeEach(() => {
  process.env.CRUMB_TIER = "cloud";
  process.env.AISTACK_API_KEY = "test-key";
  prompts.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as { messages?: Array<{ content: string }> };
    const ok = (data: unknown) => ({ ok: true, status: 200, headers: new Headers(), json: async () => data }) as unknown as Response;
    // The question's vector equals B's secret item, so a missing workspace
    // filter would rank B's item first.
    if (String(url).endsWith("/embeddings")) return ok({ data: [{ index: 0, embedding: vec(0) }] });
    prompts.push((body.messages ?? []).map(m => m.content).join("\n"));
    return ok({ choices: [{ message: { content: '{"summary":"ok","points":[{"text":"x","cites":["FB-1"]}]}' } }] });
  }));
});

async function seed(name: string, title: string, body: string, hot: number) {
  const [ws] = await db.insert(workspaces).values({
    slug: `iso-${randomUUID().slice(0, 8)}`, name, planId: "growth", subscriptionStatus: "active",
  }).returning();
  made.push(ws!.id);
  const [acct] = await db.insert(accounts).values({ workspaceId: ws!.id, name: `${name} customer` }).returning();
  const [who] = await db.insert(accountUsers).values({ workspaceId: ws!.id, accountId: acct!.id, email: `a@${name.toLowerCase()}.test`, name: "A", initials: "A" }).returning();
  const [item] = await db.insert(items).values({
    workspaceId: ws!.id, accountId: acct!.id, submitterId: who!.id, seq: 1, shortId: "FB-1", title, body, type: "idea",
  }).returning();
  await db.insert(itemEmbeddings).values({ itemId: item!.id, workspaceId: ws!.id, embedding: vec(hot), model: "test", dim: DIM });
  const [pm] = await db.insert(workspaceUsers).values({ workspaceId: ws!.id, email: `pm@${name.toLowerCase()}.test`, name: "PM", initials: "PM" }).returning();
  const full = (await db.select().from(workspaces).where(eq(workspaces.id, ws!.id)))[0]!;
  return { ws: full as Workspace, account: acct!, item: item!, pm: pm! };
}

describe.skipIf(!reachable && !process.env.CI)("AI sees one workspace only (db)", () => {
  afterAll(async () => {
    vi.unstubAllGlobals();
    for (const id of made) await db.delete(workspaces).where(eq(workspaces.id, id));
  });

  it("Ask leaves out requests from a source an admin turned AI off for", async () => {
    const { ws, item, account } = await seed("Initech", `Pricing ${SECRET}`, SECRET, 0);
    await db.update(items).set({ source: "zendesk" }).where(eq(items.id, item.id));
    const [open] = await db.insert(items).values({
      workspaceId: ws.id, accountId: account.id, submitterId: item.submitterId, seq: 2, shortId: "FB-2", title: "Dark mode", body: "", type: "idea",
    }).returning();
    await db.insert(itemEmbeddings).values({ itemId: open!.id, workspaceId: ws.id, embedding: vec(5), model: "test", dim: DIM });
    const { askFeedback } = await import("@/lib/ai/ask");

    // By topic, and by revenue: that question takes another query.
    for (const q of ["what are customers asking about pricing?", "what do our highest-ARR accounts keep asking for?"]) {
      prompts.length = 0;
      expect((await askFeedback({ ...ws, aiOffSources: ["zendesk"] }, q, null)).ok).toBe(true);
      expect(prompts.join("\n")).toContain("Dark mode");
      expect(prompts.join("\n")).not.toContain(SECRET);
    }
    prompts.length = 0;
    await askFeedback(ws, "what are customers asking about pricing?", null);
    expect(prompts.join("\n")).toContain(SECRET);
  });

  it("Ask, summaries and the ids a merchant passes stay in their workspace", async () => {
    const a = await seed("Acme", "CSV export", "Exports time out on big files", 5);
    const b = await seed("Globex", `Pricing ${SECRET}`, `Our contract value is ${SECRET}`, 0);
    const { askFeedback } = await import("@/lib/ai/ask");
    const { refreshSummary } = await import("@/lib/summaries");

    // Ask: the nearest item in the whole table is B's.
    const asked = await askFeedback(a.ws, "what are customers asking about pricing?", null);
    expect(asked.ok).toBe(true);
    expect(prompts.length).toBe(1);
    expect(prompts[0]).toContain("CSV export");
    for (const p of prompts) expect(p).not.toContain(SECRET);

    // A summary of A's own account reads A's requests only.
    prompts.length = 0;
    const own = await refreshSummary(a.ws, a.pm.id, "account", a.account.id);
    expect(own.ok).toBe(true);
    for (const p of prompts) expect(p).not.toContain(SECRET);

    // A malicious merchant passes B's account id: refused before any model call.
    prompts.length = 0;
    const theirs = await refreshSummary(a.ws, a.pm.id, "account", b.account.id);
    expect(theirs).toEqual({ ok: false, error: "Not found." });
    expect(prompts).toEqual([]);

    // B, asking the same question, does see its own secret: the stub works.
    prompts.length = 0;
    await askFeedback(b.ws, "what are customers asking about pricing?", null);
    expect(prompts.join("\n")).toContain(SECRET);
  });
});
