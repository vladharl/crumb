import { createHmac, randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { accounts, accountUsers, db, fixRuns, items, itemTickets, workspaces, workspaceUsers } from "@crumb/db";

// "Fix with AI" from the click to the pull request, with GitHub and the model
// answered here: what Crumb sends to GitHub, what comes back by webhook, and
// that another workspace's installation can't touch a run.

process.env.GITHUB_WEBHOOK_SECRET = "test-github-secret";

const answers = vi.hoisted(() => ({ list: [] as string[], prompts: [] as string[] }));
vi.mock("@/lib/ai/fix", () => ({
  FIX_MODEL: "test-model", fixConfigured: () => true,
  fixChat: async (p: string) => { answers.prompts.push(p); return answers.list.shift() ?? null; },
}));
vi.mock("@/lib/entitlements", async (orig) => ({ ...(await orig<object>()), hasFeature: () => true, integrationsAllowed: () => true }));
vi.mock("@/lib/ai/run", async (orig) => ({ ...(await orig<object>()), withAiBudget: async (_w: unknown, fn: () => Promise<unknown>) => ({ ok: true, value: await fn() }) }));

const gh = vi.hoisted(() => ({ calls: [] as Array<{ path: string; method: string; body: Record<string, unknown> }>, workflow: true, comments: [] as unknown[], n: 40 }));
vi.mock("@/lib/integrations/github", async (orig) => {
  const real = await orig<typeof import("@/lib/integrations/github")>();
  const api = async (_id: string, path: string, init?: RequestInit) => {
    gh.calls.push({ path, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : {} });
    if (path.endsWith("crumb-fix.yml")) return new Response("{}", { status: gh.workflow ? 200 : 404 });
    if (path.endsWith("/tarball")) return new Response(new Uint8Array(tarball({ "src/list.ts": SOURCE, "src/other.ts": "export const x = 1;\n", "package.json": "{}" })));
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

import { startFix, latestFix } from "@/lib/fix/run";
import { untar } from "@/lib/fix/repo";
import { loadNeedsYou } from "@/lib/needs-you";
import { POST as webhook } from "@/app/api/integrations/github/webhook/route";

const tag = randomUUID().slice(0, 8);
const SOURCE = "export function sizes(list: number[]) {\n  return list.map((n) => n + 1);\n}\n";
const FIX = "VERDICT: FIX\nCAUSE: It adds one to every size.\nFILE: src/list.ts\n<<<<<<< FIND\n  return list.map((n) => n + 1);\n=======\n  return list.map((n) => n);\n>>>>>>> REPLACE";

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
  let pm: typeof workspaceUsers.$inferSelect;
  let seq = 0;

  beforeAll(async () => {
    [ws] = (await db.insert(workspaces).values({ slug: `fix-${tag}`, name: "Acme", githubAppInstallId: `7${Date.now()}`, githubDefaultRepo: "acme/app" }).returning()) as [typeof ws];
    made.push(ws.id);
    [pm] = (await db.insert(workspaceUsers).values({ workspaceId: ws.id, email: `pm-${tag}@acme.test`, name: "Pim", initials: "P", role: "pm" }).returning()) as [typeof pm];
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
    answers.list = ["BUG", "1", FIX, FIX, "VERSION A: BROKEN\nVERSION B: GOOD", "VERSION A: GOOD\nVERSION B: BROKEN"];
    expect(await startFix(ws, pm, it.shortId, "https://crumb.test")).toEqual({ ok: true });
    const run = await settled(it.id);
    expect(run).toMatchObject({ status: "testing", changedLines: 2, repo: "acme/app" });

    const issue = gh.calls.find((c) => c.method === "POST" && c.path === "/repos/acme/app/issues")!;
    expect(issue.body.labels).toEqual(["crumb-fix"]);
    expect(issue.body.title).toBe("Fix: It adds one to every size");
    expect(JSON.stringify(issue.body)).not.toMatch(/Zebra|Quincy/);
    expect(issue.body.body).toContain("+  return list.map((n) => n);");
    const [link] = await db.select().from(itemTickets).where(eq(itemTickets.itemId, it.id));
    expect(link!.ticketKey).toBe(run.issueKey);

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
    answers.list = ["BUG", "1", FIX, FIX, "VERSION A: BROKEN\nVERSION B: GOOD", "VERSION A: GOOD\nVERSION B: BROKEN"];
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
    answers.list = ["BUG", "1", FIX, FIX, "VERSION A: BROKEN\nVERSION B: GOOD", "VERSION A: GOOD\nVERSION B: BROKEN"];
    expect(await startFix(ws, pm, it.shortId, null)).toEqual({ ok: true });
    await settled(it.id);
    expect(await startFix(ws, pm, it.shortId, null)).toEqual({ ok: false, error: "fix_running" });
  });

  it("refuses engineers' viewers, a repository without the workflow, and other workspaces' requests", async () => {
    const it = await request();
    expect(await startFix(ws, { ...pm, role: "viewer" }, it.shortId, null)).toMatchObject({ error: "forbidden" });
    expect(await startFix({ ...ws, githubDefaultRepo: null }, pm, it.shortId, null)).toMatchObject({ error: "no_fix_repo" });
    expect(await startFix({ ...ws, id: randomUUID() }, pm, it.shortId, null)).toMatchObject({ error: "not_found" });
    gh.workflow = false;
    expect(await startFix(ws, pm, it.shortId, null)).toMatchObject({ error: "no_fix_workflow" });
    gh.workflow = true;
    expect(await db.select().from(fixRuns).where(eq(fixRuns.itemId, it.id))).toEqual([]);
  });

  it("gives up on a run whose process was lost", async () => {
    const it = await request();
    await db.insert(fixRuns).values({ workspaceId: ws.id, itemId: it.id, repo: "acme/app", updatedAt: new Date(Date.now() - 60 * 60_000) });
    expect(await latestFix(it.id)).toMatchObject({ status: "people", why: "failed" });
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
