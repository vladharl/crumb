import { withPerms } from "./_perms";
import type { SessionUser } from "@/lib/auth";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import {
  db, accounts, accountUsers, agentProposals, agentRuns, conversations, conversationMessages, initiatives, itemEmbeddings,
  items, productAreas, roadmapFollows, workspaces, workspaceUsers, type Workspace, type WorkspaceUser,
} from "@crumb/db";

// The background reviewer end to end against Postgres: one heartbeat files
// each kind of proposal, a second files nothing new, live AI work makes it
// stop, and a teammate's yes does the one change (and a no sticks).
// The model is scripted; everything else is real. Skipped locally when no
// database answers; CI has one, so there it fails instead.

const h = vi.hoisted(() => ({
  session: null as unknown,
  asked: [] as string[],
  waiting: 0,
  place: new Map<string, string>(),
}));
vi.mock("@/lib/ai/agent", () => ({
  AGENT_MODEL: "test-model",
  agentAiConfigured: () => true,
  agentAsk: async (_prompt: string, _guard: unknown, _max: number, scope: string) => {
    h.asked.push(scope);
    if (scope === "merge") return "YES";
    if (scope === "vote") return '{"entry":"e1"}';
    if (scope === "vote-check") return "YES";
    return "NO";
  },
}));
vi.mock("@/lib/ai/product-map", () => ({
  placeRequests: async (reqs: Array<{ id: string }>) => {
    h.asked.push("place");
    return new Map(reqs.filter((r) => h.place.has(r.id)).map((r) => [r.id, h.place.get(r.id)!]));
  },
}));
vi.mock("@/lib/ai/aistack", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/aistack")>()),
  aiQueueStats: () => ({ active: 0, waiting: h.waiting, background: 0 }),
}));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  emailConfigured: () => true,
  sendStatusChangeNotification: async () => true,
}));
vi.mock("@/lib/webhooks", () => ({ emitEvent: async () => {} }));
vi.mock("@/lib/server", () => ({ getActiveSession: async () => h.session }));
vi.mock("next/headers", () => ({ headers: () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

process.env.CRUMB_TIER = "cloud";

import { agentOn, runWorkspace } from "@/lib/agent/heartbeat";
import { decideProposal } from "@/lib/agent/decide";
import { loadProposals } from "@/lib/agent/proposals";

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("background reviewer heartbeat", () => {
  let ws: Workspace;
  let lead: SessionUser;
  const id: Record<string, string> = {};
  let areaId = "", entryId = "", chatId = "";
  const old = new Date(Date.now() - 3 * 3_600_000);

  // Two vectors that point almost the same way, one that doesn't.
  const vec = (k: number) => Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : i === k ? 0.05 : 0));

  beforeAll(async () => {
    [ws] = await db.insert(workspaces).values({ slug: `agent-${randomUUID().slice(0, 8)}`, name: "Agent test", planId: "team", subscriptionStatus: "active" }).returning();
    [lead] = (await db.insert(workspaceUsers).values({ workspaceId: ws.id, email: "lead@vendor.test", name: "Lead", initials: "L", role: "admin" }).returning()).map(withPerms);
    h.session = { workspace: ws, user: lead };
    const [acct] = await db.insert(accounts).values({ workspaceId: ws.id, name: "Initech" }).returning({ id: accounts.id });
    const [pat] = await db.insert(accountUsers).values({ workspaceId: ws.id, accountId: acct.id, email: "pat@initech.test", name: "Pat", initials: "P" }).returning({ id: accountUsers.id });
    id.pat = pat.id;

    const [theme] = await db.insert(productAreas).values({ workspaceId: ws.id, name: "Billing" }).returning({ id: productAreas.id });
    [{ id: areaId }] = await db.insert(productAreas).values({ workspaceId: ws.id, parentId: theme.id, name: "Invoices" }).returning({ id: productAreas.id });
    [{ id: entryId }] = await db.insert(initiatives).values({
      workspaceId: ws.id, seq: 1, shortId: "IN-1", name: "Text reminders", isPublic: true, roadmapColumn: "next",
    }).returning({ id: initiatives.id });

    const file = async (seq: number, title: string, at: Date, placed = false) => {
      const [row] = await db.insert(items).values({
        workspaceId: ws.id, accountId: acct.id, submitterId: pat.id, seq, shortId: `FB-${seq}`, title, type: "idea",
        source: "widget", createdAt: at, ...(placed ? { productAreaId: areaId } : {}),
      }).returning({ id: items.id });
      id[`FB-${seq}`] = row.id;
      return row.id;
    };
    await file(1, "Export invoices as PDF", new Date(old.getTime() - 3_600_000), true);
    await file(2, "PDF export for invoices", old, true);
    await file(3, "Invoice numbering by year", old);
    await file(4, "Remind my clients by text", old, true);
    await db.insert(itemEmbeddings).values([
      { itemId: id["FB-1"], workspaceId: ws.id, embedding: vec(1), contentHash: "a", model: "t" },
      { itemId: id["FB-2"], workspaceId: ws.id, embedding: vec(2), contentHash: "b", model: "t" },
    ] as never);
    h.place.set(id["FB-3"], areaId);

    [{ id: chatId }] = await db.insert(conversations).values({
      workspaceId: ws.id, channel: "web", accountUserId: pat.id, itemId: id["FB-4"], lastCustomerAt: old, createdAt: old,
    }).returning({ id: conversations.id });
    await db.insert(conversationMessages).values([
      { conversationId: chatId, role: "customer", body: "Can you text my clients a reminder the day before?", createdAt: old },
      { conversationId: chatId, role: "agent", body: "Thanks, I filed that for the team.", createdAt: old },
      { conversationId: chatId, role: "customer", body: "Also how do I cancel my subscription", createdAt: old },
    ]);
  });

  afterAll(async () => {
    if (!ws) return;
    await db.delete(conversations).where(eq(conversations.workspaceId, ws.id));
    await db.delete(items).where(eq(items.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  });

  beforeEach(() => { h.asked.length = 0; h.waiting = 0; });

  const pending = () => db.select().from(agentProposals)
    .where(and(eq(agentProposals.workspaceId, ws.id), eq(agentProposals.status, "pending")));

  it("stops before any model call when live AI work waits", async () => {
    h.waiting = 1;
    const r = await runWorkspace(ws, Date.now() + 60_000);
    expect(r.stopped).toBe("yield");
    expect(r.modelCalls).toBe(0);
    expect(h.asked).toEqual([]);
    // The chat was not marked read, so the next heartbeat reads it.
    const [c] = await db.select({ at: conversations.reviewedAt }).from(conversations).where(eq(conversations.id, chatId));
    expect(c.at).toBeNull();
  });

  it("files one proposal of each kind, with reasons code wrote", async () => {
    expect(agentOn(ws)).toBe(true);
    const r = await runWorkspace(ws, Date.now() + 60_000);
    expect(r.stopped).toBeNull();
    const rows = await pending();
    const by = Object.fromEntries(rows.map((p) => [p.kind, p]));
    expect(Object.keys(by).sort()).toEqual(["handoff", "merge", "place", "vote"]);
    expect(by.place).toMatchObject({ itemId: id["FB-3"], areaId, reason: "Looks like it belongs in Billing / Invoices" });
    // The newer request folds into the older one.
    expect(by.merge).toMatchObject({ itemId: id["FB-2"], targetItemId: id["FB-1"] });
    expect(by.vote).toMatchObject({ itemId: id["FB-4"], initiativeId: entryId });
    // "cancel my subscription" is caught by words, with no model call for it.
    expect(by.handoff).toMatchObject({ conversationId: chatId, detail: "cancel" });
    expect(h.asked).not.toContain("handoff");
  });

  it("files nothing twice", async () => {
    // The chat is quiet and was read; nothing new came in.
    const r = await runWorkspace(ws, Date.now() + 60_000);
    expect(r.proposed).toBe(0);
    expect(h.asked).not.toContain("merge");
    expect(h.asked).not.toContain("vote");
    expect((await pending()).length).toBe(4);
  });

  it("asks once about a request no area fits, and again when the map changes", async () => {
    const [acct] = await db.select({ id: accounts.id }).from(accounts).where(eq(accounts.workspaceId, ws.id));
    const [odd] = await db.insert(items).values({
      workspaceId: ws.id, accountId: acct.id, submitterId: id.pat, seq: 9, shortId: "FB-9", title: "Hello there", type: "idea",
      source: "widget", createdAt: old,
    }).returning({ id: items.id });
    const asks = async () => { h.asked.length = 0; await runWorkspace(ws, Date.now() + 60_000); return h.asked.filter((s) => s === "place").length; };
    expect(await asks()).toBe(1);
    expect(await asks()).toBe(0);
    expect((await pending()).some((p) => p.itemId === odd.id)).toBe(false);
    const [theme] = await db.select({ id: productAreas.id }).from(productAreas).where(and(eq(productAreas.workspaceId, ws.id), eq(productAreas.name, "Billing")));
    const [greetings] = await db.insert(productAreas).values({ workspaceId: ws.id, parentId: theme.id, name: "Greetings" }).returning({ id: productAreas.id });
    expect(await asks()).toBe(1);
    expect(await asks()).toBe(0);
    await db.update(productAreas).set({ updatedAt: new Date(Date.now() + 1000) }).where(eq(productAreas.id, greetings.id));
    h.place.set(odd.id, greetings.id);
    expect(await asks()).toBe(1);
    expect((await pending()).find((p) => p.itemId === odd.id)).toMatchObject({ areaId: greetings.id });
    await db.delete(items).where(eq(items.id, odd.id));
  });

  it("shows each one in Needs you as a question", async () => {
    const rows = await loadProposals(ws.id, 20);
    expect(rows.map((r) => r.title).sort()).toEqual([
      "Add FB-4 to “Text reminders”?",
      "Hand FB-4’s chat to a person?",
      "Merge FB-2 into FB-1?",
      "Put FB-3 on the map?",
    ]);
    expect(rows.every((r) => r.proposal?.id)).toBe(true);
  });

  it("does the one change on yes, records a no, and never asks again", async () => {
    const rows = Object.fromEntries((await pending()).map((p) => [p.kind, p]));
    expect(await decideProposal(ws, lead, rows.place.id, true)).toEqual({ ok: true, status: "accepted" });
    expect(await decideProposal(ws, lead, rows.merge.id, true)).toEqual({ ok: true, status: "accepted" });
    expect(await decideProposal(ws, lead, rows.vote.id, true)).toEqual({ ok: true, status: "accepted" });
    expect(await decideProposal(ws, lead, rows.handoff.id, false)).toEqual({ ok: true, status: "rejected" });

    const [fb3] = await db.select({ area: items.productAreaId }).from(items).where(eq(items.id, id["FB-3"]));
    expect(fb3.area).toBe(areaId);
    const [fb2] = await db.select({ into: items.mergedIntoId, status: items.status }).from(items).where(eq(items.id, id["FB-2"]));
    expect(fb2).toEqual({ into: id["FB-1"], status: "duplicate" });
    const [fb4] = await db.select({ entry: items.initiativeId }).from(items).where(eq(items.id, id["FB-4"]));
    expect(fb4.entry).toBe(entryId);
    const follows = await db.select().from(roadmapFollows).where(eq(roadmapFollows.initiativeId, entryId));
    expect(follows.map((f) => f.accountUserId)).toEqual([id.pat]);
    const [chat] = await db.select({ status: conversations.status }).from(conversations).where(eq(conversations.id, chatId));
    expect(chat.status).toBe("open");

    // The customer writes again: the chat is read again, but the handoff
    // someone said no to stays answered.
    await db.update(conversations).set({ lastCustomerAt: new Date(Date.now() - 3_600_000) }).where(eq(conversations.id, chatId));
    const r = await runWorkspace(ws, Date.now() + 60_000);
    expect(r.proposed).toBe(0);
    expect(await pending()).toEqual([]);
  });

  it("only lets admins and PMs answer, and only in their own workspace", async () => {
    const [p] = await db.insert(agentProposals).values({ workspaceId: ws.id, kind: "place", key: `place:${randomUUID()}`, itemId: id["FB-1"], areaId, reason: "x" }).returning();
    expect(await decideProposal(ws, withPerms({ ...lead, role: "member" }), p.id, true)).toEqual({ ok: false, error: "forbidden" });
    const other = { ...ws, id: randomUUID() };
    expect(await decideProposal(other, lead, p.id, true)).toEqual({ ok: false, error: "not_found" });
    // FB-1 is already on the map, so a yes finds nothing to do.
    expect(await decideProposal(ws, lead, p.id, true)).toEqual({ ok: true, status: "stale" });
  });

  it("does nothing when the team turned it off", async () => {
    expect(agentOn({ ...ws, agent: { mode: "off" } })).toBe(false);
    expect(agentOn({ ...ws, aiDisabled: true })).toBe(false);
    const runs = await db.select().from(agentRuns).where(eq(agentRuns.workspaceId, ws.id));
    expect(runs.every((r) => r.finishedAt)).toBe(true);
  });
});
