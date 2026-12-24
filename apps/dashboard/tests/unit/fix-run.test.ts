import { withPerms } from "./_perms";
import type { SessionUser } from "@/lib/auth";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { accounts, accountUsers, db, fixPasses, fixRuns, items, itemTickets, routingRules, workspaces, workspaceUsers } from "@crumb/db";

// "Fix with AI" from the click to the pull request, with GitHub and the model
// answered here: what Crumb sends to GitHub, what comes back by webhook, and
// that another workspace's installation can't touch a run.

process.env.GITHUB_WEBHOOK_SECRET = "test-github-secret";

const answers = vi.hoisted(() => ({ list: [] as string[], prompts: [] as string[] }));
vi.mock("@/lib/ai/fix", () => ({
  FIX_MODEL: "test-model", fixConfigured: () => true,
  // The second look before an automatic fix (lib/flow/topic.ts) finds nothing here.
  fixChat: async (p: string) => { if (p.includes("five yes-or-no questions")) return "LOST: no\nMONEY: no\nPRIVACY: no\nLEGAL: no\nHARM: no"; answers.prompts.push(p); return answers.list.shift() ?? null; },
}));
vi.mock("@/lib/flow/gate", () => ({ modelTested: () => true }));
vi.mock("@/lib/entitlements", async (orig) => ({ ...(await orig<object>()), hasFeature: () => true, integrationsAllowed: () => true }));
vi.mock("@/lib/ai/run", async (orig) => ({ ...(await orig<object>()), withAiBudget: async (_w: unknown, fn: () => Promise<unknown>) => ({ ok: true, value: await fn() }) }));

const gh = vi.hoisted(() => ({ calls: [] as Array<{ path: string; method: string; body: Record<string, unknown> }>, workflow: true, file: null as string | null, isPrivate: true as boolean | undefined, approvals: 1, checks: ["test"], comments: [] as unknown[], opened: [] as string[], down: false, n: 40 }));
vi.mock("@/lib/integrations/github", async (orig) => {
  const real = await orig<typeof import("@/lib/integrations/github")>();
  const api = async (_id: string, path: string, init?: RequestInit) => {
    gh.calls.push({ path, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : {} });
    if (gh.down) return new Response("{}", { status: 502 });
    if (path.includes("/issues?labels=")) return Response.json(gh.opened.filter((l) => path.includes(`labels=${l}&`)).map(() => ({ number: 3 })));
    if (path.endsWith("crumb-fix.yml")) return gh.workflow ? Response.json({ content: Buffer.from(gh.file ?? YML).toString("base64") }) : new Response("{}", { status: 404 });
    if (/^\/repos\/[^/]+\/[^/]+$/.test(path)) return Response.json({ default_branch: "main", private: gh.isPrivate });
    if (path.includes("/rules/branches/main")) return Response.json([
      ...(gh.approvals >= 0 ? [{ type: "pull_request", parameters: { required_approving_review_count: gh.approvals } }] : []),
      ...(gh.checks.length ? [{ type: "required_status_checks", parameters: { required_status_checks: gh.checks.map((context) => ({ context })) } }] : []),
    ]);
    if (path.endsWith("/tarball")) return new Response(new Uint8Array(tarball({ "src/list.ts": SOURCE, "tests/list.test.ts": TESTS, "src/other.ts": "export const x = 1;\n", "package.json": "{}" })));
    if (path.includes("/comments")) return Response.json(gh.comments);
    return new Response("{}", { status: 500 });
  };
  return {
    ...real, githubApi: api,
    createIssue: async (_id: string, repo: string, input: Record<string, unknown>) => {
      gh.calls.push({ path: `/repos/${repo}/issues`, method: "POST", body: input });
      const n = gh.n++;
      return { number: n, nodeId: `I_${n}_${tag}`, url: `https://github.com/${repo}/issues/${n}`, title: String(input.title), state: "open" };
    },
  };
});

import { fixProblem, fixSetup, latestFix, publishFix, startFix } from "@/lib/fix/run";
import { makePass } from "@/lib/fix/pass";
import { settleItem } from "@/lib/flow/run";
import { customerStep, MAX_AUTO_RUNS, readFixAuto } from "@/lib/fix/auto";
import { untar } from "@/lib/fix/repo";
import { loadNeedsYou } from "@/lib/needs-you";
import { POST as webhook } from "@/app/api/integrations/github/webhook/route";

const tag = randomUUID().slice(0, 8);
const SOURCE = "export function sizes(list: number[]) {\n  return list.map((n) => n + 1);\n}\n";
const FIX = "VERDICT: FIX\nCAUSE: It adds one to every size.\nFILE: src/list.ts\n<<<<<<< FIND\n  return list.map((n) => n + 1);\n=======\n  return list.map((n) => n);\n>>>>>>> REPLACE";

const TESTS = 'import { sizes } from "../src/list";\ntest("none", () => expect(sizes([])).toEqual([]));\n';
const TEST = '<<<<<<< TEST\ntest("keeps a size", () => expect(sizes([4])).toEqual([4]));\n>>>>>>> END';
const COPIED = readFileSync(join(__dirname, "../../public/crumb-fix.yml"), "utf8");
const YML = COPIED.replace('CHECK: ""', 'CHECK: "test"').replace('DEPLOY: ""', 'DEPLOY: "deploy.yml"').replace('HEALTH: ""', 'HEALTH: "curl -f https://acme.test"');
const SURE = ["VERSION A: BROKEN\nVERSION B: GOOD", "VERSION A: GOOD\nVERSION B: BROKEN"];

function tarball(files: Record<string, string>): Buffer {
  const blocks: Buffer[] = [];
  const entry = (name: string, body: Buffer, type: string) => {
    const h = Buffer.alloc(512);
    h.write(name.slice(0, 100), 0); h.write(body.length.toString(8).padStart(11, "0"), 124); h.write(type, 156);
    blocks.push(h, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  };
  for (const [p, t] of Object.entries(files)) {
    const full = `acme-app-abc123/${p}`;
    if (full.length > 100) {
      const rec = ` path=${full}\n`;
      const len = rec.length + String(rec.length + 3).length;
      entry("pax", Buffer.from(`${len}${rec}`), "x");
    }
    entry(full, Buffer.from(t), "0");
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

const reachable = await db.select().from(workspaces).limit(1).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("fix with AI", () => {
  const made: string[] = [];
  let ws: typeof workspaces.$inferSelect;
  let pm: SessionUser;
  let seq = 0;

  beforeAll(async () => {
    [ws] = (await db.insert(workspaces).values({ slug: `fix-${tag}`, name: "Acme", githubAppInstallId: `7${Date.now()}`, githubDefaultRepo: "acme/app" }).returning()) as [typeof ws];
    made.push(ws.id);
    [pm] = ((await db.insert(workspaceUsers).values({ workspaceId: ws.id, email: `pm-${tag}@acme.test`, name: "Pim", initials: "P", role: "pm" }).returning()).map(withPerms)) as [typeof pm];
  });
  afterAll(async () => { if (made.length) await db.delete(workspaces).where(inArray(workspaces.id, made)); });

  async function request() {
    const [a] = await db.insert(accounts).values({ workspaceId: ws.id, name: "Zebra Holdings" }).returning();
    const [u] = await db.insert(accountUsers).values({ workspaceId: ws.id, accountId: a!.id, email: `c${++seq}-${tag}@zebra.test`, name: "Quincy", initials: "Q" }).returning();
    const [it] = await db.insert(items).values({
      workspaceId: ws.id, accountId: a!.id, submitterId: u!.id, seq, shortId: `FB-${seq}`, type: "bug",
      title: "Sizes list is one too high", body: "Quincy from Zebra here, sizes are off by one",
    }).returning();
    return it!;
  }
  const settled = async (itemId: string) => {
    await vi.waitFor(async () => { expect((await latestFix(itemId))!.status).not.toBe("writing"); }, { timeout: 5000 });
    return (await latestFix(itemId))!;
  };
  const deliver = (installation: string, key: string, label: string | null, extra: Record<string, unknown> = {}) => {
    const [repo, n] = key.split("#") as [string, string];
    const body = JSON.stringify({
      action: label ? "labeled" : "closed", ...(label ? { label: { name: label } } : {}),
      issue: { number: Number(n), html_url: `https://github.com/${repo}/issues/${n}`, state: label ? "open" : "closed", state_reason: label ? null : "completed", ...extra },
      repository: { full_name: repo }, installation: { id: Number(installation) },
    });
    return webhook(new Request("http://localhost/webhook", {
      method: "POST", body,
      headers: { "x-github-event": "issues", "x-hub-signature-256": `sha256=${createHmac("sha256", "test-github-secret").update(body).digest("hex")}` },
    }));
  };
  const needs = async () => (await loadNeedsYou(ws, pm)).filter((n) => n.kind === "fix" || n.kind === "shipped");

  it("goes from the click to a pull request to telling the customer", async () => {
    const it = await request();
    answers.list = ["BUG", "1", FIX, FIX, ...SURE, TEST];
    expect(await startFix(ws, pm, it.shortId, "https://crumb.test")).toEqual({ ok: true });
    const run = await settled(it.id);
    expect(run).toMatchObject({ status: "testing", changedLines: 2, repo: "acme/app" });

    const issue = gh.calls.find((c) => c.method === "POST" && c.path === "/repos/acme/app/issues")!;
    expect(issue.body.labels).toEqual(["crumb-fix"]);
    expect(issue.body.title).toBe("Fix: It adds one to every size");
    expect(JSON.stringify(issue.body)).not.toMatch(/Zebra|Quincy/);
    expect(issue.body.body).toContain("+  return list.map((n) => n);");
    expect(issue.body.body).toContain("~~~~~~~test\ndiff --git a/tests/list.test.ts");
    // The link is saved just after the run says "testing".
    await vi.waitFor(async () => {
      const [link] = await db.select().from(itemTickets).where(eq(itemTickets.itemId, it.id));
      expect(link?.ticketKey).toBe(run.issueKey);
    }, { timeout: 5000 });

    // Another workspace's installation says the same thing: nothing moves.
    gh.comments = [{ user: { login: "github-actions[bot]" }, body: "Pull request: https://github.com/acme/app/pull/41" }];
    expect((await deliver("999", run.issueKey!, "crumb-fix-ready")).status).toBe(200);
    expect((await latestFix(it.id))!.status).toBe("testing");

    expect((await deliver(ws.githubAppInstallId!, run.issueKey!, "crumb-fix-ready")).status).toBe(200);
    expect(await latestFix(it.id)).toMatchObject({ status: "ready", prUrl: "https://github.com/acme/app/pull/41" });
    expect((await needs()).map((n) => n.title)).toEqual([`A fix for ${it.shortId} is ready to review`]);

    // Merging closes the issue: the fix leaves the list, the customer is next.
    await deliver(ws.githubAppInstallId!, run.issueKey!, null);
    expect((await needs()).map((n) => n.title)).toEqual([`${run.issueKey} is done. Tell the customer?`]);
    await db.delete(items).where(eq(items.id, it.id));
  });

  it("sends a failed test run to a person, until someone takes it", async () => {
    const it = await request();
    answers.list = ["BUG", "1", FIX, FIX, ...SURE, TEST];
    await startFix(ws, pm, it.shortId, null);
    const run = await settled(it.id);
    await deliver(ws.githubAppInstallId!, run.issueKey!, "crumb-needs-person");
    expect(await latestFix(it.id)).toMatchObject({ status: "people", why: "tests" });
    expect((await needs())[0]).toMatchObject({ title: `${it.shortId} needs a person to fix it` });
    await db.update(items).set({ assigneeId: pm.id }).where(eq(items.id, it.id));
    expect(await needs()).toEqual([]);
  });

  it("opens no issue when the model isn't sure, and can be tried again", async () => {
    const it = await request();
    gh.calls.length = 0;
    answers.list = ["BUG", "1", "VERDICT: PEOPLE\nCAUSE: The list looks right.", "VERDICT: PEOPLE\nCAUSE: The list looks right."];
    await startFix(ws, pm, it.shortId, null);
    expect(await settled(it.id)).toMatchObject({ status: "people", why: "unsure", detail: "The list looks right." });
    expect(gh.calls.some((c) => c.method === "POST")).toBe(false);
    answers.list = ["BUG", "1", FIX, FIX, ...SURE, TEST];
    expect(await startFix(ws, pm, it.shortId, null)).toEqual({ ok: true });
    await settled(it.id);
    expect(await startFix(ws, pm, it.shortId, null)).toEqual({ ok: false, error: "fix_running" });
  });

  it("refuses engineers' viewers, a repository without the workflow, and other workspaces' requests", async () => {
    const it = await request();
    expect(await startFix(ws, withPerms({ ...pm, role: "viewer" }), it.shortId, null)).toMatchObject({ error: "forbidden" });
    expect(await startFix({ ...ws, githubDefaultRepo: null }, pm, it.shortId, null)).toMatchObject({ error: "no_fix_repo" });
    expect(await startFix({ ...ws, id: randomUUID() }, pm, it.shortId, null)).toMatchObject({ error: "not_found" });
    gh.workflow = false;
    expect(await startFix(ws, pm, it.shortId, null)).toMatchObject({ error: "no_fix_workflow" });
    gh.workflow = true;
    expect(await db.select().from(fixRuns).where(eq(fixRuns.itemId, it.id))).toEqual([]);
  });

  it("refuses a repository that isn't protected, or whose workflow isn't ours", async () => {
    const it = await request();
    const why = async () => { const r = await startFix(ws, pm, it.shortId, null); return r.ok ? null : r.error; };
    gh.approvals = 0; expect(await why()).toBe("unprotected_main");
    gh.approvals = -1; expect(await why()).toBe("unprotected_main");
    gh.approvals = 1; gh.checks = []; expect(await why()).toBe("unprotected_main");
    gh.checks = ["test"];
    gh.file = YML.replace('MAX_LINES: "20"', 'MAX_LINES: "900"'); expect(await why()).toBe("fix_workflow_changed");
    gh.file = YML.replace("- run: npm ci", "- run: echo ${{ secrets.KEY }}"); expect(await why()).toBe("fix_workflow_secrets");
    gh.file = YML.replace("- run: npm ci", "- uses: a/b@v1"); expect(await why()).toBe("fix_workflow_unpinned");
    gh.file = null;
    expect(await db.select().from(fixRuns).where(eq(fixRuns.itemId, it.id))).toEqual([]);
  });

  it("keeps a fix for a public repository here until a teammate has read it", async () => {
    for (const isPrivate of [false, undefined]) {
      gh.isPrivate = isPrivate; gh.calls.length = 0;
      const it = await request();
      answers.list = ["BUG", "1", FIX, FIX, ...SURE, TEST];
      await startFix(ws, pm, it.shortId, null);
      expect(await settled(it.id)).toMatchObject({ status: "held", issueKey: null, changedLines: 2 });
      expect(gh.calls.some((c) => c.method === "POST")).toBe(false);
      expect((await needs()).map((n) => n.title)).toContain(`A fix for ${it.shortId} is ready to read`);
      expect(await startFix(ws, pm, it.shortId, null)).toMatchObject({ error: "fix_running" });
      expect(await publishFix(ws, withPerms({ ...pm, role: "viewer" }), it.shortId, null)).toMatchObject({ error: "forbidden" });
      gh.approvals = 0;
      expect(await publishFix(ws, pm, it.shortId, null)).toMatchObject({ error: "unprotected_main" });
      gh.approvals = 1;
      expect(await Promise.all([publishFix(ws, pm, it.shortId, null), publishFix(ws, pm, it.shortId, null)])).toContainEqual({ ok: true });
      expect(gh.calls.filter((c) => c.method === "POST" && c.path.endsWith("/issues"))).toHaveLength(1);
      expect(await latestFix(it.id)).toMatchObject({ status: "testing" });
      await db.delete(items).where(eq(items.id, it.id));
    }
    gh.isPrivate = true;
  });

  it("gives up on a run whose process was lost", async () => {
    const it = await request();
    await db.insert(fixRuns).values({ workspaceId: ws.id, itemId: it.id, repo: "acme/app", updatedAt: new Date(Date.now() - 60 * 60_000) });
    expect(await latestFix(it.id)).toMatchObject({ status: "people", why: "failed" });
  });

  // ── without the click ──
  describe("a customer's report starts it", () => {
    const GOOD = ["BUG", "1", FIX, FIX, ...SURE, TEST];
    let admin: SessionUser;
    const url = (n: string) => ({ body: `Pull request: https://github.com/acme/app/pull/${n}`, user: { login: "github-actions[bot]", type: "Bot" } });
    beforeAll(async () => {
      [admin] = ((await db.insert(workspaceUsers).values({ workspaceId: ws.id, email: `ad-${tag}@acme.test`, name: "Ada", initials: "A", role: "admin" }).returning()).map(withPerms)) as [typeof admin];
    });
    const turn = async (dial: "off" | "watch" | "draft" | "ship", repo = "acme/app") => {
      [ws] = (await db.update(workspaces).set({ fix: { repo, dial, by: admin.id } }).where(eq(workspaces.id, ws.id)).returning()) as [typeof ws];
    };
    const rule = async () => { await db.insert(routingRules).values({ workspaceId: ws.id, name: "Small bugs", match: { types: ["bug"] }, outcome: "fix" }); };
    beforeEach(async () => {
      gh.approvals = 0;
      await db.delete(fixRuns).where(eq(fixRuns.workspaceId, ws.id));
      await db.delete(routingRules).where(eq(routingRules.workspaceId, ws.id));
      await rule();
    });
    afterAll(() => { gh.approvals = 1; });
    async function report(over: Partial<typeof items.$inferInsert> = {}) {
      const it = await request();
      const [item] = await db.update(items).set({ source: "widget", ...over }).where(eq(items.id, it.id)).returning();
      return item!;
    }
    const go = async (over?: Partial<typeof items.$inferInsert>) => {
      const item = await report(over);
      answers.list = [...GOOD];
      gh.calls.length = 0;
      return { item, started: (await settleItem(ws.id, item.id))?.started ?? false };
    };
    const labels = () => gh.calls.find((c) => c.path.endsWith("/issues") && c.method === "POST")?.body.labels;
    const status = async (id: string) => (await db.select({ s: items.status }).from(items).where(eq(items.id, id)))[0]!.s;

    it("stays off until an admin turns it on, for this repository and what a rule picks", async () => {
      await turn("off");
      expect((await go()).started).toBe(false);
      await turn("ship", "acme/other"); // turned on for another repository
      expect((await go()).started).toBe(false);
      await turn("ship");
      expect((await go({ type: "idea" })).started).toBe(false);
      await db.delete(routingRules).where(eq(routingRules.workspaceId, ws.id));
      expect((await go()).started).toBe(false);
      await rule();
      await db.update(workspaceUsers).set({ role: "viewer" }).where(eq(workspaceUsers.id, admin.id));
      expect((await go()).started).toBe(false);
      await db.update(workspaceUsers).set({ role: "admin" }).where(eq(workspaceUsers.id, admin.id));
      expect(await db.select().from(fixPasses).where(eq(fixPasses.workspaceId, ws.id))).toEqual([]);
    });

    it("waits for an approval unless the admin chose to ship", async () => {
      gh.approvals = 1;
      await turn("draft");
      const { item, started } = await go();
      expect(started).toBe(true);
      const run = await settled(item.id);
      expect(run).toMatchObject({ auto: true, ship: false });
      expect(labels()).toEqual(["crumb-fix"]);
      expect(await status(item.id)).toBe("open"); // a draft is no news for the customer
      expect(customerStep(run)).toBeNull();
      gh.comments = [url("5")];
      await deliver(ws.githubAppInstallId!, run.issueKey!, "crumb-fix-shipped");
      expect((await latestFix(item.id))!.status).toBe("testing");
    });

    it("never ships from a click, from another source, or past a branch that asks for an approval", async () => {
      await turn("ship");
      gh.approvals = 1;
      const clicked = await report();
      answers.list = [...GOOD];
      expect(await startFix(ws, admin, clicked.shortId, null)).toEqual({ ok: true });
      expect((await settled(clicked.id)).ship).toBe(false);
      for (const source of ["widget", "slack", "zendesk", null]) {
        await db.delete(fixRuns).where(eq(fixRuns.workspaceId, ws.id));
        const { item, started } = await go({ source });
        expect([source, started]).toEqual([source, true]);
        expect((await settled(item.id)).ship).toBe(false);
        expect(labels()).toEqual(["crumb-fix"]);
      }
      // Without an approval to wait for, those have nowhere safe to go.
      gh.approvals = 0;
      expect((await go({ source: "slack" })).started).toBe(false);
    }, 20_000);

    it("ships nothing until CHECK, DEPLOY and HEALTH are filled in", async () => {
      await turn("ship");
      gh.file = COPIED;
      expect((await go()).started).toBe(false);
      expect(await fixProblem(ws, true)).toBe("ship_not_filled_in");
      gh.file = null;
    });

    it("takes a customer's bug through every step to shipped", async () => {
      await turn("ship");
      const { item, started } = await go();
      expect(started).toBe(true);
      const run = await settled(item.id);
      expect(run).toMatchObject({ status: "testing", auto: true, ship: true });
      expect(labels()).toEqual(["crumb-ship", "crumb-fix"]);
      await vi.waitFor(async () => expect(await status(item.id)).toBe("progress"));
      gh.comments = [url("6")];
      const seen: unknown[] = [];
      for (const l of ["crumb-fix-ready", "crumb-fix-shipping", "crumb-fix-ready", "crumb-fix-shipped", "crumb-fix-shipping"]) {
        await deliver(ws.githubAppInstallId!, run.issueKey!, l);
        seen.push(customerStep(await latestFix(item.id)));
      }
      expect(seen).toEqual(["testing", "shipping", "shipping", "shipped", "shipped"]);
      expect(await status(item.id)).toBe("shipped");
      expect((await latestFix(item.id))!.prUrl).toBe("https://github.com/acme/app/pull/6");
    });

    it("asks a person when the deploy fails, and shows the customer no step", async () => {
      await turn("ship");
      const { item } = await go();
      const run = await settled(item.id);
      gh.comments = [url("7")];
      await deliver(ws.githubAppInstallId!, run.issueKey!, "crumb-fix-shipping");
      await deliver(ws.githubAppInstallId!, run.issueKey!, "crumb-fix-undone");
      const now = (await latestFix(item.id))!;
      expect(now).toMatchObject({ status: "people", why: "ship" });
      expect(customerStep(now)).toBeNull();
      expect(await status(item.id)).toBe("progress");
    });

    it("takes a live fix back when the app has errors afterwards", async () => {
      await turn("ship");
      const { item } = await go();
      const run = await settled(item.id);
      gh.comments = [url("8")];
      for (const l of ["crumb-fix-ready", "crumb-fix-shipping", "crumb-fix-shipped"]) await deliver(ws.githubAppInstallId!, run.issueKey!, l);
      expect(await status(item.id)).toBe("shipped");
      await deliver(ws.githubAppInstallId!, run.issueKey!, "crumb-fix-undone");
      expect(await latestFix(item.id)).toMatchObject({ status: "people", why: "undone", verdict: null });
      expect(await status(item.id)).toBe("progress");
    });

    it("ships only with a pass that is good now, once", async () => {
      await turn("ship");
      const ships = async (prepare: (id: string) => Promise<unknown>) => {
        const item = await report();
        await prepare(item.id);
        answers.list = [...GOOD];
        const r = await startFix(ws, admin, item.shortId, null, true);
        return { item, ship: r.ok && (await settled(item.id)).ship };
      };
      const pass = (id: string, repo = "acme/app", by = admin.id) => makePass(ws.id, id, repo, by);
      expect((await ships(async () => {})).ship).toBe(false);
      expect((await ships((id) => pass(id, "acme/app", pm.id))).ship).toBe(false);
      expect((await ships((id) => pass(id, "acme/other"))).ship).toBe(false);
      const another = await report();
      expect((await ships(() => pass(another.id))).ship).toBe(false);
      expect((await ships(async (id) => { await pass(id); await db.update(fixPasses).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(fixPasses.itemId, id)); })).ship).toBe(false);
      const good = await ships((id) => pass(id));
      expect(good.ship).toBe(true);
      // Used up: another try goes to a teammate.
      await deliver(ws.githubAppInstallId!, (await latestFix(good.item.id))!.issueKey!, "crumb-needs-person");
      gh.approvals = 1;
      answers.list = [...GOOD];
      expect(await startFix(ws, admin, good.item.shortId, null, true)).toEqual({ ok: true });
      expect((await settled(good.item.id)).ship).toBe(false);
    }, 20_000);

    it("needs no approval to ship by a pass, but still a pull request and a check", async () => {
      gh.approvals = 0;
      expect(await fixProblem(ws, true)).toBeNull();
      expect(await fixProblem(ws, false)).toBe("unprotected_main");
      gh.approvals = 1;
      expect(await fixProblem(ws, true)).toBe("needs_approval");
      gh.approvals = 0; gh.checks = [];
      expect(await fixProblem(ws, true)).toBe("unprotected_main");
      gh.approvals = 1; gh.checks = ["test"];
    });

    it("shows an admin which setup steps are done", async () => {
      gh.approvals = 1;
      expect(await fixSetup(ws)).toMatchObject({ workflow: "ok", approvals: 1, checked: true });
      gh.workflow = false; gh.approvals = -1;
      expect(await fixSetup(ws)).toMatchObject({ workflow: "missing", approvals: null });
      gh.workflow = true; gh.approvals = 1; gh.file = YML.replace("permissions:", "permissions: # x\n  id: 1");
      expect(await fixSetup(ws)).toMatchObject({ workflow: "changed" });
      gh.file = null;
      // No pull request from the workflow yet: nobody knows, so no tick.
      const other = { ...ws, githubDefaultRepo: "acme/new" };
      expect(await fixSetup(other)).toMatchObject({ actions: false, shipped: false });
      gh.opened = ["crumb-fix-ready"];
      expect(await fixSetup(other)).toMatchObject({ actions: true, shipped: false });
      gh.opened.push("crumb-fix-shipped");
      expect(await fixSetup(other)).toMatchObject({ actions: true, shipped: true });
      gh.opened = [];
      gh.down = true;
      expect(await fixSetup(ws)).toBeNull();
      gh.down = false;
    });

    it("counts a shipping customer's limit for the whole company", async () => {
      await turn("ship");
      const item = await report();
      await db.insert(fixRuns).values(Array.from({ length: 3 }, () => ({ workspaceId: ws.id, itemId: item.id, repo: "acme/app", model: "m", auto: true, status: "people" })));
      // A colleague of theirs, whom the limit per person would let through.
      const [mate] = await db.insert(accountUsers).values({ workspaceId: ws.id, accountId: item.accountId, email: `mate-${tag}@zebra.test`, name: "Mo", initials: "M" }).returning();
      const mates = { accountId: item.accountId, submitterId: mate!.id };
      expect((await go(mates)).started).toBe(false);
      gh.approvals = 1;
      await turn("draft");
      const next = await go(mates);
      expect(next.started).toBe(true);
      await settled(next.item.id);
    });

    it("stops after the first fix that went wrong while it shipped", async () => {
      await turn("ship");
      const { item } = await go();
      const run = await settled(item.id);
      gh.comments = [url("9")];
      await deliver(ws.githubAppInstallId!, run.issueKey!, "crumb-fix-shipping");
      await deliver(ws.githubAppInstallId!, run.issueKey!, "crumb-fix-undone");
      await vi.waitFor(async () => {
        const [now] = await db.select().from(workspaces).where(eq(workspaces.id, ws.id));
        expect(now!.fix?.paused).toMatchObject({ bad: 1, of: 1 });
      });
      expect((await go()).started).toBe(false);
    });

    it("stops at the daily limit", async () => {
      await turn("ship");
      const item = await report();
      await db.insert(fixRuns).values(Array.from({ length: MAX_AUTO_RUNS }, () => ({ workspaceId: ws.id, itemId: item.id, repo: "acme/app", model: "m", auto: true, status: "people" })));
      expect((await go()).started).toBe(false);
    });

    it("reads bad settings as off", () => {
      expect(readFixAuto({ repo: "acme/app", dial: "ship" }, "acme/app").dial).toBe("ship");
      expect(readFixAuto({ repo: "acme/app", dial: "yes" as never }, "acme/app").dial).toBe("off");
      // The old switch for the test customer turns nothing on.
      expect(readFixAuto({ repo: "acme/app", auto: "ship" } as never, "acme/app").dial).toBe("off");
      expect(readFixAuto({ dial: "ship" }, null).dial).toBe("off");
    });
  });
});

describe("untar", () => {
  it("reads source files, long paths included, and skips the rest", async () => {
    const { gunzipSync } = await import("node:zlib");
    const long = `src/${"deep/".repeat(22)}view.ts`;
    const got = untar(gunzipSync(tarball({ "src/a.ts": "a\n", [long]: "b\n", "package.json": "{}", ".github/workflows/x.yml": "x" })));
    expect(got).toEqual([{ path: "src/a.ts", text: "a\n" }, { path: long, text: "b\n" }]);
  });
});
