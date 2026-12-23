import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, accounts, accountUsers, customRoles, itemEmbeddings, items, usageEvents, workspaces, workspaceUsers } from "@crumb/db";

// A role without "See ARR" must not learn it from Ask: no amount goes into the
// prompt, and a usage count is never cut by an ARR band. Runs the real route
// with a stubbed model that records each prompt.

const session = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/server", () => ({ getActiveSession: async () => session.current }));

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const DIM = 1024;
const vec = Array.from({ length: DIM }, (_, i) => (i === 0 ? 1 : 0));
const prompts: string[] = [];
let reply = "";
let wsId = "";

beforeEach(() => {
  process.env.CRUMB_TIER = "cloud";
  process.env.AISTACK_API_KEY = "test-key";
  prompts.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: { body: string }) => {
    const ok = (data: unknown) => ({ ok: true, status: 200, headers: new Headers(), json: async () => data }) as unknown as Response;
    if (String(url).endsWith("/embeddings")) return ok({ data: [{ index: 0, embedding: vec }] });
    prompts.push((JSON.parse(init.body) as { messages: Array<{ content: string }> }).messages.map((m) => m.content).join("\n"));
    return ok({ choices: [{ message: { content: reply } }] });
  }));
});

describe.skipIf(!reachable && !process.env.CI)("Ask and roles that can't see ARR (db)", () => {
  afterAll(async () => {
    vi.unstubAllGlobals();
    if (wsId) await db.delete(workspaces).where(eq(workspaces.id, wsId));
  });

  it("keeps ARR out of the prompt and the answer for them, and in for everyone else", async () => {
    const [ws] = await db.insert(workspaces).values({ slug: `arr-${randomUUID().slice(0, 8)}`, name: "Arr", planId: "growth", subscriptionStatus: "active" }).returning();
    wsId = ws!.id;
    const [role] = await db.insert(customRoles).values({ workspaceId: wsId, name: "Support", baseRole: "pm", deny: ["arr.view"] }).returning();
    const [pm, support] = await db.insert(workspaceUsers).values([
      { workspaceId: wsId, email: "pm@arr.test", name: "PM", initials: "PM", role: "pm" },
      { workspaceId: wsId, email: "s@arr.test", name: "S", initials: "S", role: "pm", customRoleId: role!.id },
    ]).returning();
    const [big, small] = await db.insert(accounts).values([
      { workspaceId: wsId, name: "Big", arrCents: 73_700_000 }, { workspaceId: wsId, name: "Small", arrCents: 100_000 },
    ]).returning();
    const [who] = await db.insert(accountUsers).values({ workspaceId: wsId, accountId: big!.id, email: "a@big.test", name: "A", initials: "A" }).returning();
    const [item] = await db.insert(items).values({ workspaceId: wsId, accountId: big!.id, submitterId: who!.id, seq: 1, shortId: "FB-1", title: "CSV export", body: "Too slow", type: "idea" }).returning();
    await db.insert(itemEmbeddings).values({ itemId: item!.id, workspaceId: wsId, embedding: vec, model: "test", dim: DIM });
    await db.insert(usageEvents).values([big!, small!].map((a) => ({ workspaceId: wsId, accountId: a.id, name: "export", ts: new Date() })));

    const { POST } = await import("../../ee/app/api/v1/ask/route");
    const ask = async (user: unknown, question: string) => {
      prompts.length = 0;
      session.current = { workspace: ws, user };
      const res = await POST(new Request("http://x/api/v1/ask", { method: "POST", body: JSON.stringify({ question }) }));
      expect(res.status).toBe(200);
      return (await res.json()) as { answer: string };
    };

    reply = "They want exports [FB-1].";
    const q = "What do our highest-ARR customers want this month?";
    await ask(pm, q);
    expect(prompts.join("\n")).toContain("$737k");
    await ask(support, q);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("CSV export");
    expect(prompts[0]).not.toContain("$");

    reply = '{"metric":"accounts_using_event","event_name":"export","window_days":7,"arr_tier":"enterprise"}';
    const u = "How many enterprise accounts used export in the last 7 days?";
    expect((await ask(pm, u)).answer).toBe("1 enterprise accounts used `export` in the last 7 days.");
    expect((await ask(support, u)).answer).toBe("2 accounts used `export` in the last 7 days. This counts every account, because your role can't see ARR.");
  });
});
