import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { aiTokens, db, workspaces } from "@crumb/db";

// Where a workspace's AI calls go: a call for no workspace is refused, a
// workspace with its own server never reaches Crumb's chat models, and each
// call's tokens are counted for the workspace it was made for.

type Call = { host: string; path: string; key: string; model: string };
const calls: Call[] = [];
let script: (c: Call) => Response | Promise<Response>;
const json = (status: number, data: unknown = {}) => ({ ok: status < 300, status, headers: new Headers(), json: async () => data }) as unknown as Response;
const usage = { prompt_tokens: 100, completion_tokens: 7 };
const chat = (text = "ok") => json(200, { choices: [{ message: { content: text } }], usage });

const ENV = {
  CRUMB_TIER: "cloud",
  AISTACK_API_KEY: "crumb-key", AISTACK_BASE_URL: "http://crumb-main/v1", AISTACK_RETRY_BASE_MS: "1", AISTACK_QUEUE_DEADLINE_MS: "40",
  AISTACK_FALLBACK_BASE_URL: "http://crumb-backup/v1", AISTACK_FALLBACK_API_KEY: "backup-key", AISTACK_FALLBACK_MODEL: "backup",
  CRUMB_LINE_CHECKER: "fallback",
};
for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);

const { aistackChat, aiQueueStats, chatEndpoints } = await import("@/lib/ai/aistack");
const { embedText } = await import("@/lib/ai/embeddings");
const { fixChat } = await import("@/lib/ai/fix");
const { newGuard } = await import("@/lib/ai/guard");
const { runAiScoped, aiScope, scopeOf } = await import("@/lib/ai/scope");
const { recordTokens } = await import("@/lib/ai/tokens");

const own = { name: "own" as const, base: "https://their-ai.example/v1", key: "their-key", model: "their-model" };
const opts = { maxTokens: 10, temperature: 0, scope: "test", guard: "self" as const };
const theirs = (id: string = randomUUID()) => ({ workspace: { id, route: { own } } });

beforeEach(() => {
  calls.length = 0;
  script = () => chat();
  vi.stubEnv("CRUMB_AI_TOOL", "");
  vi.stubGlobal("fetch", async (url: string, init: { body: string; headers: Record<string, string> }) => {
    const u = new URL(url);
    const c = { host: u.host, path: u.pathname, key: init.headers.Authorization!, model: JSON.parse(init.body).model };
    calls.push(c);
    return script(c);
  });
});

describe("a call for no workspace", () => {
  it("is refused and reaches no server, chat or embedding", async () => {
    expect(await aistackChat("hi", opts)).toBeNull();
    expect(await embedText("hi")).toBeNull();
    expect(await runAiScoped({ noFallback: true }, () => aistackChat("hi", opts))).toBeNull();
    expect(calls).toEqual([]);
  });

  it("is allowed for the AI tests, but never in a running app", async () => {
    vi.stubEnv("CRUMB_AI_TOOL", "1");
    expect(await aistackChat("hi", opts)).toBe("ok");
    vi.stubEnv("NODE_ENV", "production");
    expect(await aistackChat("hi", opts)).toBeNull();
    vi.stubEnv("NODE_ENV", "test");
    expect(calls).toHaveLength(1);
  });
});

describe("a workspace with its own server", () => {
  const chatHosts = () => [...new Set(calls.filter(c => c.path.endsWith("/chat/completions")).map(c => c.host))];

  it("sends every kind of chat call there, with its own key and model", async () => {
    await runAiScoped(theirs(), async () => {
      await aistackChat("plain", opts);
      // The code-fix client opens a scope of its own inside this one.
      await fixChat("fix", { maxTokens: 10, temperature: 0, guard: newGuard() });
      await runAiScoped({ background: true }, () => aistackChat("nested", opts));
      // Crumb Line's checker asks for Crumb's servers in another order.
      await aistackChat("checker", { ...opts, endpoints: [{ name: "fallback", base: "http://crumb-backup/v1", key: "k", model: "backup" }] });
    });
    expect(calls).toHaveLength(4);
    for (const c of calls) expect(c).toEqual({ host: "their-ai.example", path: "/v1/chat/completions", key: "Bearer their-key", model: "their-model" });
  });

  it.each([
    ["is down", () => Promise.reject(new Error("ECONNREFUSED"))],
    ["is busy", () => json(503)],
    ["refuses the key", () => json(401)],
    ["does not know the model", () => json(404)],
  ])("gets no answer from Crumb's models when its server %s", async (_n, fail) => {
    script = c => (c.host === "their-ai.example" ? fail() : chat("from Crumb"));
    expect(await runAiScoped(theirs(), () => aistackChat("hi", opts))).toBeNull();
    expect(chatHosts()).toEqual(["their-ai.example"]);
  });

  it("keeps the search index on Crumb's embedding model", async () => {
    script = () => json(200, { data: [{ index: 0, embedding: Array(1024).fill(1) }], usage });
    expect(await runAiScoped(theirs(), () => embedText("hi"))).toHaveLength(1024);
    expect(calls.map(c => [c.host, c.path])).toEqual([["crumb-main", "/v1/embeddings"]]);
  });

  it("waits in its own line, apart from Crumb's and from other workspaces'", async () => {
    const free: Array<() => void> = [];
    const held = new Promise<void>(r => free.push(r));
    script = async c => { if (c.host === "crumb-main") await held; return chat(c.host); };
    const slow = runAiScoped(scopeOf({ id: randomUUID(), aiFallbackDisabled: true }), () => aistackChat("crumb", opts));
    expect(await runAiScoped(theirs(), () => aistackChat("a", opts))).toBe("their-ai.example");
    expect(aiQueueStats()).toMatchObject({ active: 1, waiting: 0 });
    free[0]!();
    expect(await slow).toBe("crumb-main");
  });

  it("runs four of its calls at once, and the fifth waits", async () => {
    let running = 0, most = 0;
    script = async () => { most = Math.max(most, ++running); await new Promise(r => setTimeout(r, 5)); running--; return chat(); };
    const scope = theirs();
    await Promise.all(Array.from({ length: 9 }, () => runAiScoped(scope, () => aistackChat("x", opts))));
    expect(calls).toHaveLength(9);
    expect(most).toBe(4);
  });
});

describe("scopes inside scopes", () => {
  it("keep the workspace and only get stricter", async () => {
    const outer = { ...theirs(), noFallback: true, background: true };
    await runAiScoped(outer, () => runAiScoped({ noFallback: false, background: false }, async () => {
      expect(aiScope()).toEqual(outer);
    }));
  });

  it("leave Crumb's own route as it was: main server, then the backup unless it is off", async () => {
    const names = (aiFallbackDisabled: boolean) => runAiScoped(scopeOf({ id: randomUUID(), aiFallbackDisabled }), async () => chatEndpoints().map(e => e.name));
    expect(await names(false)).toEqual(["primary", "fallback"]);
    expect(await names(true)).toEqual(["primary"]);
  });
});

// Routes are decided in one place. A second one could disagree with it.
it("only lib/ai/scope.ts picks a workspace's route", () => {
  const root = join(__dirname, "../..");
  const files = ["app", "lib", "ee"].flatMap(d => (readdirSync(join(root, d), { recursive: true }) as string[]).map(f => join(d, f)))
    .filter(f => /\.tsx?$/.test(f) && !f.includes("node_modules"));
  expect(files.length).toBeGreaterThan(100);
  expect(files.filter(f => /\broute:\s*["{]/.test(readFileSync(join(root, f), "utf8")) && /ai\/scope/.test(readFileSync(join(root, f), "utf8")))).toEqual([]);
});

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("token counts", () => {
  let id = "";
  beforeAll(async () => {
    const [ws] = await db.insert(workspaces).values({ slug: `tok-${randomUUID().slice(0, 8)}`, name: "Tokens" }).returning({ id: workspaces.id });
    id = ws!.id;
  });
  afterAll(async () => { if (id) await db.delete(workspaces).where(eq(workspaces.id, id)); });
  const rows = () => db.select().from(aiTokens).where(eq(aiTokens.workspaceId, id)).orderBy(aiTokens.model, aiTokens.day);

  it("adds up parallel calls per model, and counts only answered ones", async () => {
    const scope = scopeOf({ id, aiFallbackDisabled: true });
    await Promise.all(Array.from({ length: 5 }, () => runAiScoped(scope, () => aistackChat("x", opts))));
    await runAiScoped(theirs(id), () => aistackChat("x", opts));
    script = () => json(400);
    await runAiScoped(scope, () => aistackChat("x", opts));
    // Written after the answer, so nobody waits for the count.
    await vi.waitFor(async () => expect((await rows()).reduce((n, r) => n + r.calls, 0)).toBe(6));
    const got = await rows();
    expect(got.find(r => r.model === "their-model")).toMatchObject({ calls: 1, input: 100, output: 7 });
    expect(got.find(r => r.model !== "their-model")).toMatchObject({ calls: 5, input: 500, output: 35 });
  });

  it("splits days in UTC, and takes a server that reports nothing or nonsense", async () => {
    await recordTokens(id, "odd", undefined, new Date("2026-01-01T23:59:59Z"));
    await recordTokens(id, "odd", { prompt_tokens: "9", completion_tokens: -3 }, new Date("2026-01-02T00:00:01Z"));
    expect((await rows()).filter(r => r.model === "odd").map(r => [r.day, r.calls, r.input, r.output])).toEqual([["2026-01-01", 1, 0, 0], ["2026-01-02", 1, 0, 0]]);
  });

  it("never fails the call when the count can't be saved", async () => {
    await expect(recordTokens(randomUUID(), "m", usage)).resolves.toBeUndefined();
  });
});
