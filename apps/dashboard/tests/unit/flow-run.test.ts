import { withPerms } from "./_perms";
import type { SessionUser } from "@/lib/auth";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { accounts, accountUsers, auditEvents, db, dedupeSuggestions, fixRuns, flowDecisions, items, queues, routingRules, workspaces, workspaceUsers } from "@crumb/db";

// The whole way of one request (lib/flow/run.ts) against a real database:
// what starts, what is written down, who may change it, how a pull request's
// end comes back, and what stops it all. The fix writer is a stand-in here;
// fix-run.test.ts covers it.

const fix = vi.hoisted(() => ({ on: true, fail: false, asked: [] as string[], clear: "HAPPENED: nothing bad\nLOST: no\nMONEY: no\nPRIVACY: no\nLEGAL: no\nHARM: no", topic: null as string | null, topicAsked: 0 }));
vi.mock("@/lib/ai/fix", async (orig) => ({ ...(await orig<object>()), fixChat: async () => { fix.topicAsked++; return fix.topic; } }));
const model = vi.hoisted(() => ({ tested: true }));
vi.mock("@/lib/flow/gate", () => ({ modelTested: () => model.tested }));
const budget = vi.hoisted(() => ({ ok: true }));
vi.mock("@/lib/ai/run", async (orig) => ({ ...(await orig<object>()), withAiBudget: async (_ws: unknown, fn: () => Promise<unknown>) => (budget.ok ? { ok: true, value: await fn() } : { ok: false, error: "ai_cap_reached" }) }));
vi.mock("@/lib/fix/run", async (orig) => ({
  ...(await orig<object>()),
  fixAvailable: () => fix.on,
  autoFixAvailable: () => fix.on,
  startFix: async (ws: { id: string }, user: { id: string; role: string }, shortId: string, _o: unknown, auto = false) => {
    if (user.role === "viewer") return { ok: false, error: "forbidden" };
    if (fix.fail) return { ok: false, error: "no_fix_workflow" };
    fix.asked.push(shortId);
    const [it] = await db.select({ id: items.id }).from(items).where(eq(items.shortId, shortId)).limit(1).then((r) => r);
    await db.insert(fixRuns).values({ workspaceId: ws.id, itemId: it!.id, repo: "acme/app", auto, requestedById: user.id });
    return { ok: true };
  },
}));
vi.mock("@/lib/entitlements", async (orig) => ({ ...(await orig<object>()), hasFeature: () => true, integrationsAllowed: () => true }));
const gh = vi.hoisted(() => ({ pr: {} as Record<string, unknown> | null }));
vi.mock("@/lib/integrations/github", async (orig) => ({
  ...(await orig<object>()),
  githubApi: async () => (gh.pr ? Response.json(gh.pr) : new Response("{}", { status: 404 })),
}));

import { checkBrake, decisionFor, fixClosed, fixPending, flowTally, previewFlow, setLane, settleItem, syncVerdicts, turnDownFix } from "@/lib/flow/run";
import { routeItem } from "@/lib/routing-db";
import { loadNeedsYou } from "@/lib/needs-you";
import { readFixAuto } from "@/lib/fix/auto";

const tag = randomUUID().slice(0, 8);
const reachable = await db.select().from(workspaces).limit(1).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("feedback flow", () => {
  let ws: typeof workspaces.$inferSelect;
  let other: typeof workspaces.$inferSelect;
  let admin: SessionUser;
  let viewer: SessionUser;
  let bugs: string, support: string;
  let seq = 0;
  const install = `8${Date.now()}`;
  // The workspaces the webhook finds on an installation.
  const holding = (id: string) => db.select().from(workspaces).where(eq(workspaces.githubAppInstallId, id));
  const text = { title: "Export button does nothing", body: "I click Export on the payroll page and no file arrives." };

  const set = async (fx: Record<string, unknown>) => {
    [ws] = (await db.update(workspaces).set({ fix: { repo: "acme/app", by: admin.id, ...fx } as never }).where(eq(workspaces.id, ws.id)).returning()) as [typeof ws];
  };
  async function report(over: Partial<typeof items.$inferInsert> = {}, submitter?: string) {
    let by = submitter;
    const n = ++seq;
    const [a] = await db.insert(accounts).values({ workspaceId: ws.id, name: `Co ${n}` }).returning();
    if (!by) by = (await db.insert(accountUsers).values({ workspaceId: ws.id, accountId: a!.id, email: `c${n}-${tag}@co.test`, name: "Cy", initials: "C" }).returning())[0]!.id;
    const [it] = await db.insert(items).values({ workspaceId: ws.id, accountId: a!.id, submitterId: by, seq: n, shortId: `FL-${tag}-${n}`, type: "bug", source: "widget", ...text, ...over }).returning();
    return it!;
  }
  const lane = async (id: string) => (await db.select().from(items).where(eq(items.id, id)))[0]!;
  const ready = async (over: Partial<typeof fixRuns.$inferInsert> = {}) => {
    const it = await report({ lane: "fix" });
    const [r] = await db.insert(fixRuns).values({ workspaceId: ws.id, itemId: it.id, repo: "acme/app", auto: true, status: "ready", issueKey: `acme/app#${1000 + seq}`, prUrl: `https://github.com/acme/app/pull/${2000 + seq}`, ...over }).returning();
    return { it, run: r! };
  };
  const runOf = async (id: string) => (await db.select().from(fixRuns).where(eq(fixRuns.id, id)))[0]!;

  beforeAll(async () => {
    [ws] = (await db.insert(workspaces).values({ slug: `flow-${tag}`, name: "Flow", githubAppInstallId: install, githubDefaultRepo: "acme/app" }).returning()) as [typeof ws];
    [other] = (await db.insert(workspaces).values({ slug: `flow-o-${tag}`, name: "Other", githubAppInstallId: `${install}9`, githubDefaultRepo: "acme/app" }).returning()) as [typeof other];
    [admin, viewer] = ((await db.insert(workspaceUsers).values([
      { workspaceId: ws.id, email: `a-${tag}@f.test`, name: "Ada", initials: "A", role: "admin" },
      { workspaceId: ws.id, email: `v-${tag}@f.test`, name: "Vic", initials: "V", role: "viewer" },
    ]).returning()).map(withPerms)) as [typeof admin, typeof viewer];
    [bugs, support] = (await db.insert(queues).values([{ workspaceId: ws.id, name: "Bugs" }, { workspaceId: ws.id, name: "Support" }]).returning()).map((q) => q.id) as [string, string];
  });
  afterAll(async () => { if (ws) await db.delete(workspaces).where(eq(workspaces.id, ws.id)); if (other) await db.delete(workspaces).where(eq(workspaces.id, other.id)); });
  beforeEach(async () => {
    fix.on = true; fix.fail = false; fix.asked = []; fix.topic = fix.clear; fix.topicAsked = 0; budget.ok = true; gh.pr = null; model.tested = true;
    await db.delete(fixRuns).where(eq(fixRuns.workspaceId, ws.id));
    await db.delete(routingRules).where(eq(routingRules.workspaceId, ws.id));
    await db.insert(routingRules).values([
      { workspaceId: ws.id, position: 0, name: "Small bugs", match: { types: ["bug"] }, outcome: "fix", queueId: bugs },
      { workspaceId: ws.id, position: 1, name: "Ideas", match: { types: ["idea"] }, outcome: "product" },
      { workspaceId: ws.id, position: 2, name: "The rest", match: {}, queueId: support },
    ]);
    await set({ dial: "draft" });
  });

  it("changes nothing for a workspace whose rules don't say where requests go", async () => {
    await db.update(routingRules).set({ outcome: null }).where(eq(routingRules.workspaceId, ws.id));
    const it = await report();
    expect(await settleItem(ws.id, it.id)).toBeNull();
    expect((await lane(it.id)).lane).toBeNull();
    expect(await decisionFor(it.id)).toBeNull();
  });

  it("starts a fix, once, and writes down why", async () => {
    const it = await report();
    const all = await Promise.all([settleItem(ws.id, it.id), settleItem(ws.id, it.id), settleItem(ws.id, it.id)]);
    expect(all.filter((r) => r?.started)).toHaveLength(1);
    expect(fix.asked).toEqual([it.shortId]);
    expect((await lane(it.id)).lane).toBe("fix");
    const d = (await decisionFor(it.id))!;
    expect(d).toMatchObject({ ruleName: "Small bugs", wanted: "fix", lane: "fix", stopped: null });
    expect(d.checks.length).toBeGreaterThan(8);
    expect(d.checks.every((c) => c.ok)).toBe(true);
  });

  it("tells the customer's open request to wait only while a fix that ships may start", async () => {
    const it = await report();
    expect(await fixPending(ws, it)).toBe(false); // a draft shows no steps
    await set({ dial: "ship" });
    expect(await fixPending(ws, it)).toBe(true);
    expect(await fixPending(ws, { ...it, source: "slack" })).toBe(false);
    expect(await fixPending(ws, { ...it, createdAt: new Date(Date.now() - 3 * 60_000) })).toBe(false);
    await settleItem(ws.id, it.id);
    expect(await fixPending(ws, it)).toBe(true); // decided, about to start
    const idea = await report({ type: "idea" });
    await settleItem(ws.id, idea.id);
    expect(await fixPending(ws, idea)).toBe(false);
  });

  it("starts nothing on a model that didn't pass the AI tests", async () => {
    model.tested = false;
    const it = await report();
    expect(await settleItem(ws.id, it.id)).toEqual({ lane: "person", started: false });
    expect((await decisionFor(it.id))!.stopped).toBe("ai");
  });

  it("lets a teammate turn down a fix that waits here, and counts it for the brake", async () => {
    const { it, run } = await ready({ status: "held", prUrl: null, issueKey: null });
    expect(await turnDownFix(ws, viewer, it.shortId)).toMatchObject({ error: "forbidden" });
    expect(await turnDownFix(other, admin, it.shortId)).toMatchObject({ error: "not_found" });
    expect(await turnDownFix(ws, admin, it.shortId)).toEqual({ ok: true });
    expect(await runOf(run.id)).toMatchObject({ status: "people", why: "turned_down", verdict: "rejected", decidedBy: "Ada" });
    expect((await lane(it.id)).lane).toBe("person");
    expect(await turnDownFix(ws, admin, it.shortId)).toMatchObject({ error: "not_found" });
  });

  it("goes by what Crumb AI read, and moves the queue with it", async () => {
    const it = await report({ type: "idea" });
    const [plain] = await db.select().from(routingRules).where(and(eq(routingRules.workspaceId, ws.id), eq(routingRules.name, "Ideas")));
    const placed = await routeItem(ws.id, it.id);
    expect(placed?.id).toBe(plain!.id);
    expect(await settleItem(ws.id, it.id, { type: "bug", placed })).toEqual({ lane: "fix", started: true });
    expect((await lane(it.id)).queueId).toBe(bugs);
    // A queue a teammate picked in between stays.
    const two = await report({ type: "question" });
    const p2 = await routeItem(ws.id, two.id);
    await db.update(items).set({ queueId: null }).where(eq(items.id, two.id));
    await db.update(items).set({ queueId: support }).where(eq(items.id, two.id));
    await settleItem(ws.id, two.id, { type: "bug", placed: { ...p2!, queueId: null } });
    expect((await lane(two.id)).queueId).toBe(support);
    // Nonsense from the model is not a type.
    const three = await report({ type: "idea" });
    expect(await settleItem(ws.id, three.id, { type: "DEPLOY" })).toEqual({ lane: "product", started: false });
  });

  it("watches without starting, and stays off for another repository or a lost admin", async () => {
    await set({ dial: "watch" });
    const w = await report();
    expect(await settleItem(ws.id, w.id)).toEqual({ lane: "person", started: false });
    expect(await decisionFor(w.id)).toMatchObject({ wanted: "fix", stopped: "dial" });
    await set({ dial: "draft", repo: "acme/old" });
    expect(await settleItem(ws.id, (await report()).id)).toEqual({ lane: "person", started: false });
    await set({ dial: "draft", by: viewer.id });
    const g = await report();
    expect(await settleItem(ws.id, g.id)).toEqual({ lane: "person", started: false });
    expect((await decisionFor(g.id))!.stopped).toBe("start");
    await set({ dial: "draft" });
    fix.fail = true;
    const f = await report();
    expect(await settleItem(ws.id, f.id)).toEqual({ lane: "person", started: false });
    expect((await lane(f.id)).lane).toBe("person");
    expect(fix.asked).toEqual([]);
  });

  it("asks the model about the topic before any fix, and only a clear no passes", async () => {
    for (const answer of ["LOST: yes\nMONEY: no\nPRIVACY: no\nLEGAL: no\nHARM: no", "", null]) {
      fix.topic = answer;
      const it = await report({ body: "Half a day of typing in the notebook, poof." });
      expect([answer, await settleItem(ws.id, it.id)]).toEqual([answer, { lane: "person", started: false }]);
      expect((await decisionFor(it.id))!.stopped).toBe("topic");
    }
    expect(fix.asked).toEqual([]);
    // Out of AI for the month: no second look, so no fix.
    fix.topic = fix.clear; budget.ok = false;
    const capped = await report();
    await settleItem(ws.id, capped.id);
    expect((await decisionFor(capped.id))!.stopped).toBe("ai");
    // Watching shows the same answer. Nobody asks when it's going elsewhere.
    budget.ok = true; fix.topic = "MONEY: yes"; await set({ dial: "watch" });
    const w = await report();
    await settleItem(ws.id, w.id);
    expect((await decisionFor(w.id))!.stopped).toBe("topic");
    fix.topicAsked = 0;
    await settleItem(ws.id, (await report({ type: "idea" })).id);
    expect(fix.topicAsked).toBe(0);
    expect(fix.asked).toEqual([]);
  });

  it("holds the limits when many reports arrive at once", async () => {
    await set({ dial: "draft", perDay: 4 });
    const one = await report();
    const flood = await Promise.all(Array.from({ length: 6 }, () => report({}, one.submitterId!)));
    await Promise.all([one, ...flood].map((i) => settleItem(ws.id, i.id)));
    expect(fix.asked).toHaveLength(3); // one customer
    const crowd = await Promise.all(Array.from({ length: 6 }, () => report()));
    await Promise.all(crowd.map((i) => settleItem(ws.id, i.id)));
    expect(fix.asked).toHaveLength(4); // the day
  });

  it("doesn't fix the same problem twice, unless the first was turned down", async () => {
    const { it: first, run } = await ready();
    const twin = async () => {
      const t = await report();
      await db.insert(dedupeSuggestions).values({ itemId: t.id, candidateItemId: first.id, similarity: 0.95, model: "t" });
      return t;
    };
    const a = await twin();
    await settleItem(ws.id, a.id);
    expect((await decisionFor(a.id))!.stopped).toBe("same");
    await db.update(fixRuns).set({ verdict: "rejected" }).where(eq(fixRuns.id, run.id));
    const b = await twin();
    expect(await settleItem(ws.id, b.id)).toEqual({ lane: "fix", started: true });
  });

  it("never decides about another workspace's request", async () => {
    const it = await report();
    expect(await settleItem(other.id, it.id)).toBeNull();
    expect(await setLane(other, admin, it.shortId, "product")).toEqual({ ok: false, error: "not_found" });
    expect((await lane(it.id)).lane).toBeNull();
  });

  it("keeps a teammate's correction beside the first decision", async () => {
    const it = await report({ type: "idea" });
    await settleItem(ws.id, it.id);
    expect(await setLane(ws, viewer, it.shortId, "person")).toEqual({ ok: false, error: "forbidden" });
    expect(await setLane(ws, admin, it.shortId, "person")).toEqual({ ok: true });
    expect(await decisionFor(it.id)).toMatchObject({ lane: "product", correctedLane: "person", movedBy: "Ada" });
    expect(await settleItem(ws.id, it.id)).toBeNull();
    expect((await lane(it.id)).lane).toBe("person");
    const before = await flowTally(ws.id);
    expect(before.decided - before.right).toBe(1);
    await setLane(ws, admin, it.shortId, "product");
    expect((await flowTally(ws.id)).right).toBe(before.decided);
  });

  it("records who merged or turned down a fix", async () => {
    const pr = (merged: boolean, by = "octo") => ({ state: "closed", closed_at: "2026-12-22T10:00:00Z", closed_by: { login: by }, pull_request: { merged_at: merged ? "2026-12-22T10:00:00Z" : null } });
    const a = await ready();
    gh.pr = pr(true);
    await fixClosed(await holding(`${install}9`), a.run.issueKey!, "completed", "mallory"); // another installation
    expect((await runOf(a.run.id)).verdict).toBeNull();
    await fixClosed(await holding(install), a.run.issueKey!, "completed", "octo");
    expect(await runOf(a.run.id)).toMatchObject({ verdict: "merged", decidedBy: "octo" });

    // Turned down: only the cron sees it, and a person has the request again.
    const b = await ready();
    gh.pr = { state: "open", pull_request: {} };
    expect(await syncVerdicts()).toBe(0);
    gh.pr = pr(false, "rev");
    await syncVerdicts();
    expect(await runOf(b.run.id)).toMatchObject({ verdict: "rejected", decidedBy: "rev" });
    expect((await lane(b.it.id)).lane).toBe("person");

    // GitHub won't show the pull request (a private repository): the issue's own end counts.
    gh.pr = null;
    const c = await ready();
    await fixClosed(await holding(install), c.run.issueKey!, "not_planned", "octo");
    expect((await runOf(c.run.id)).verdict).toBe("rejected");
    const d = await ready();
    await fixClosed(await holding(install), d.run.issueKey!, "completed", "octo");
    expect((await runOf(d.run.id)).verdict).toBe("merged");
  });

  it("stops by itself after three bad fixes, tells an admin, and starts fresh once they looked", async () => {
    gh.pr = { state: "closed", closed_by: { login: "rev" }, pull_request: { merged_at: null } };
    await ready(); await ready();
    await syncVerdicts();
    const now = async () => (await db.select().from(workspaces).where(eq(workspaces.id, ws.id)))[0]!;
    expect(readFixAuto((await now()).fix, "acme/app").paused).toBeNull();
    await ready({ status: "people", why: "tests", prUrl: null });
    await checkBrake(ws.id);
    ws = await now();
    expect(readFixAuto(ws.fix, "acme/app")).toMatchObject({ dial: "draft", paused: { bad: 3, of: 3 } });
    expect((await db.select().from(auditEvents).where(eq(auditEvents.workspaceId, ws.id))).map((e) => e.action)).toContain("fix.paused");
    expect((await loadNeedsYou(ws, admin)).map((n) => n.title)).toContain("Auto-fix stopped itself");
    const it = await report();
    expect(await settleItem(ws.id, it.id)).toEqual({ lane: "person", started: false });
    expect((await decisionFor(it.id))!.stopped).toBe("paused");
    await set({ dial: "draft", since: new Date(Date.now() + 1000).toISOString() });
    await checkBrake(ws.id);
    expect(readFixAuto((await now()).fix, "acme/app").paused).toBeNull();
  });

  it("tries the rules on past requests without starting anything", async () => {
    const it = await report();
    const p = await previewFlow(ws);
    expect(p.rows.find((r) => r.shortId === it.shortId)).toMatchObject({ lane: "fix", rule: "Small bugs", place: "Auto-fix" });
    expect(p.places.reduce((n, x) => n + x.n, 0)).toBe(p.total);
    expect(fix.asked).toEqual([]);
    expect(await db.select().from(flowDecisions).where(eq(flowDecisions.itemId, it.id))).toEqual([]);
  });
});
