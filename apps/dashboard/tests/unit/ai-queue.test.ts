import { describe, it, expect, beforeEach, vi } from "vitest";

// The aistack client queues requests, retries busy answers and fails chat over
// to a second server. fetch is stubbed; each test scripts the answers per host.
type Script = (url: string, body: Record<string, unknown>) => Response | Promise<Response>;
const calls: Array<{ url: string; body: Record<string, unknown> }> = [];

function json(status: number, data: unknown = {}): Response {
  return { ok: status < 300, status, headers: new Headers(), json: async () => data } as unknown as Response;
}
const chat = (content: string) => json(200, { choices: [{ message: { content } }] });

function stub(script: Script) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: { body: string }) => {
    const body = JSON.parse(init.body);
    calls.push({ url: String(url), body });
    return script(String(url), body);
  }));
}

beforeEach(() => {
  vi.resetModules();
  calls.length = 0;
  for (const k of Object.keys(process.env)) if (k.startsWith("AISTACK_") || k === "EMBEDDINGS_BASE_URL") delete process.env[k];
  process.env.CRUMB_TIER = "cloud";
  process.env.AISTACK_API_KEY = "local-key";
  process.env.AISTACK_BASE_URL = "http://mini:11434/v1";
  process.env.AISTACK_RETRY_BASE_MS = "1";
});

const opts = { maxTokens: 10, temperature: 0, scope: "test", guard: "self" as const };

describe("aistack queue, retry and failover", () => {
  it("retries a busy primary until it answers", async () => {
    let n = 0;
    stub(() => (++n < 3 ? json(503) : chat("ok")));
    const { aistackChat } = await import("@/lib/ai/aistack");
    expect(await aistackChat("hi", opts)).toBe("ok");
    expect(calls).toHaveLength(3);
  });

  it("fails chat over to the fallback when the primary is down", async () => {
    process.env.AISTACK_FALLBACK_BASE_URL = "https://aistack.example/v1";
    process.env.AISTACK_FALLBACK_API_KEY = "fb-key";
    process.env.AISTACK_FALLBACK_MODEL = "big-model";
    stub((url) => (url.startsWith("http://mini") ? Promise.reject(new Error("ECONNREFUSED")) : chat("from fallback")));
    const { aistackChat } = await import("@/lib/ai/aistack");
    expect(await aistackChat("hi", opts)).toBe("from fallback");
    expect(calls.at(-1)!.body.model).toBe("big-model");
  });

  it("drops an endpoint that answers 401 and uses the next one", async () => {
    process.env.AISTACK_FALLBACK_BASE_URL = "https://aistack.example/v1";
    process.env.AISTACK_FALLBACK_API_KEY = "fb-key";
    stub((url) => (url.startsWith("http://mini") ? json(401) : chat("ok")));
    const { aistackChat } = await import("@/lib/ai/aistack");
    expect(await aistackChat("a", opts)).toBe("ok");
    expect(calls.filter((c) => c.url.startsWith("http://mini"))).toHaveLength(1);
  });

  it("gives up with null at the deadline instead of hanging", async () => {
    process.env.AISTACK_QUEUE_DEADLINE_MS = "50";
    stub(() => json(503));
    const { aistackChat } = await import("@/lib/ai/aistack");
    expect(await aistackChat("hi", opts)).toBeNull();
  });

  it("queues requests: at most AISTACK_CONCURRENCY run at once, in order", async () => {
    let inFlight = 0;
    let peak = 0;
    const order: string[] = [];
    stub(async (_url, body) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      const p = (body.messages as Array<{ content: string }>)[0].content;
      order.push(p);
      return chat(p);
    });
    const { aistackChat } = await import("@/lib/ai/aistack");
    const out = await Promise.all(["1", "2", "3", "4"].map((p) => aistackChat(p, opts)));
    expect(out).toEqual(["1", "2", "3", "4"]);
    expect(peak).toBe(1);
    expect(order).toEqual(["1", "2", "3", "4"]);
  });

  it("serves live requests before background ones, whatever came first", async () => {
    const order: string[] = [];
    stub(async (_url, body) => {
      await new Promise((r) => setTimeout(r, 5));
      const p = (body.messages as Array<{ content: string }>)[0].content;
      order.push(p);
      return chat(p);
    });
    const { aistackChat, aiQueueStats } = await import("@/lib/ai/aistack");
    const { runAiScoped } = await import("@/lib/ai/scope");
    const bg = (p: string) => runAiScoped({ noFallback: false, background: true }, () => aistackChat(p, opts));
    const first = aistackChat("live-1", opts); // takes the slot
    const b1 = bg("bg-1");
    const b2 = bg("bg-2");
    const l2 = aistackChat("live-2", opts);
    expect(aiQueueStats()).toEqual({ active: 1, waiting: 1, background: 2 });
    await Promise.all([first, b1, b2, l2]);
    expect(order).toEqual(["live-1", "live-2", "bg-1", "bg-2"]);
  });

  it("serves a person before bulk work: reviews, synced tickets, refilled embeddings", async () => {
    const order: string[] = [];
    stub(async (_url, body) => {
      await new Promise((r) => setTimeout(r, 5));
      const p = (body.messages as Array<{ content: string }>)[0].content;
      order.push(p);
      return chat(p);
    });
    const { aistackChat, aiQueueStats } = await import("@/lib/ai/aistack");
    const { runAiScoped, aiScope } = await import("@/lib/ai/scope");
    // A metered call inside bulk work opens its own scope, and stays bulk.
    const bulk = (p: string) => runAiScoped({ noFallback: false, background: true }, () =>
      runAiScoped({ noFallback: true }, () => {
        expect(aiScope()).toEqual({ noFallback: true, background: true });
        return aistackChat(p, opts);
      }));
    const all = [bulk("review-1"), bulk("review-2"), bulk("review-3"), runAiScoped({ noFallback: false }, () => aistackChat("click", opts))];
    expect(aiQueueStats()).toEqual({ active: 1, waiting: 1, background: 2 });
    await Promise.all(all);
    expect(order).toEqual(["review-1", "click", "review-2", "review-3"]);
  });

  it("holds a background request while live work waits, even with a free slot", async () => {
    process.env.AISTACK_CONCURRENCY = "2";
    const order: string[] = [];
    stub(async (_url, body) => {
      await new Promise((r) => setTimeout(r, 5));
      const p = (body.messages as Array<{ content: string }>)[0].content;
      order.push(p);
      return chat(p);
    });
    const { aistackChat } = await import("@/lib/ai/aistack");
    const { runAiScoped } = await import("@/lib/ai/scope");
    const all = [aistackChat("a", opts), aistackChat("b", opts), aistackChat("c", opts),
      runAiScoped({ noFallback: false, background: true }, () => aistackChat("bg", opts))];
    await Promise.all(all);
    expect(order.at(-1)).toBe("bg");
  });

  it("sends reasoning_effort when set and strips an inline <think> block", async () => {
    process.env.AISTACK_REASONING_EFFORT = "none";
    stub(() => chat("<think>hmm</think>\nanswer"));
    const { aistackChat } = await import("@/lib/ai/aistack");
    expect(await aistackChat("hi", opts)).toBe("answer");
    expect(calls[0].body.reasoning_effort).toBe("none");
  });

  it("never fails embeddings over to a second server", async () => {
    process.env.AISTACK_FALLBACK_BASE_URL = "https://aistack.example/v1";
    process.env.AISTACK_FALLBACK_API_KEY = "fb-key";
    process.env.AISTACK_QUEUE_DEADLINE_MS = "50";
    stub(() => json(503));
    const { embedText } = await import("@/lib/ai/embeddings");
    expect(await embedText("hello")).toBeNull();
    expect(calls.every((c) => c.url.startsWith("http://mini"))).toBe(true);
  });
});

describe("AISTACK_TIMEOUT_MS", () => {
  it("overrides the per-attempt timeout", async () => {
    process.env.AISTACK_TIMEOUT_MS = "20";
    process.env.AISTACK_QUEUE_DEADLINE_MS = "60";
    vi.stubGlobal("fetch", vi.fn((_url: string, init: { signal: AbortSignal }) =>
      new Promise<Response>((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))))));
    const { aistackChat } = await import("@/lib/ai/aistack");
    const t = Date.now();
    expect(await aistackChat("hi", opts)).toBeNull();
    expect(Date.now() - t).toBeLessThan(2000);
  });
});
