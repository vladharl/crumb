import "server-only";
import { log } from "@/lib/log";
import { aiScope } from "@/lib/ai/scope";
import { cleanOutput, type Guard } from "@/lib/ai/guard";

// Shared client for the aistack OpenAI-compatible chat endpoint. Both
// lib/ai/cluster.ts and lib/ai/ticket.ts (the cloud-edition wrappers) call
// through here so the fetch/auth/parse plumbing lives in one place. The
// community edition never imports this module — those wrappers are swapped
// for SDK-free stubs at build time (see next.config.mjs), so nothing aistack
// enters the self-host bundle.

const DEFAULT_MODEL = "qwen-35b-8bit";
const DEFAULT_BASE_URL = "https://aistack.eissa.cloud/v1";
// qwen-35b-8bit is a 36 GB build; aistack keeps one large chat model resident
// and cold-loads on a model switch, so the first call after an eviction can be
// slow. Bound it generously rather than hanging a fire-and-forget cluster call.
const TIMEOUT_MS = 120_000;

// Per-attempt timeout, overridable. Behind a front door that holds a request
// while another model unloads (the Mac mini's ondemand.py), set it to the
// queue deadline so one attempt waits instead of piling up retries there.
export function attemptTimeoutMs(fallback: number): number {
  const n = Number(process.env.AISTACK_TIMEOUT_MS?.trim());
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

// Resolved once at import. Model is overridable for experimentation; key and
// base URL are read per-call so a late-set env (tests, lazy config) still works.
export const AISTACK_MODEL = process.env.AISTACK_MODEL?.trim() || DEFAULT_MODEL;

export function aistackConfigured(): boolean {
  return chatEndpoints().length > 0;
}

// House style: no em-dashes in anything people read. Prompts whose output is
// shown to someone carry this rule; aistackChat enforces it on every reply.
export const NO_EM_DASH_RULE = "Never use em-dashes (—). Use a comma, a period or parentheses instead.";

// Dash punctuation in model output becomes a comma: an em-dash (raw, or as a
// unicode escape inside JSON) or an en-dash with spaces around it. A dash
// that opens a line or meets other punctuation is dropped. Ranges like 2–5
// and 9:00 – 17:00 stay.
export function noEmDash(text: string): string {
  return text
    .replace(/\\u2014/gi, "—")
    .replace(/(?<!\d)[ \t]+–[ \t]+(?!\d)/g, " — ")
    .replace(/^[ \t]*—[ \t]*/gm, "")
    .replace(/[ \t]*—[ \t]*(?=[.,;:!?)]|$)/gm, "")
    .replace(/[ \t]*—[ \t]*/g, ", ");
}

// One OpenAI-compatible server Crumb can send AI requests to.
export type AiEndpoint = {
  name: "primary" | "fallback";
  base: string;
  key: string;
  model: string;
  reasoningEffort?: string;
};

function env(name: string): string | undefined {
  return process.env[name]?.trim() || undefined;
}

// Chat endpoints, in the order to try them. The primary is the AISTACK_* set
// (the Mac mini's Ollama after the move); the fallback is the AISTACK_FALLBACK_*
// set (aistack, while it exists). A fallback needs its own base URL and key.
export function chatEndpoints(): AiEndpoint[] {
  const out: AiEndpoint[] = [];
  const key = env("AISTACK_API_KEY");
  if (key) {
    out.push({
      name: "primary",
      base: (env("AISTACK_BASE_URL") ?? DEFAULT_BASE_URL).replace(/\/+$/, ""),
      key,
      model: AISTACK_MODEL,
      reasoningEffort: env("AISTACK_REASONING_EFFORT"),
    });
  }
  const fbBase = env("AISTACK_FALLBACK_BASE_URL");
  const fbKey = env("AISTACK_FALLBACK_API_KEY");
  // A workspace that turned the backup server off (workspaces.
  // ai_fallback_disabled) waits for the primary instead.
  if (fbBase && fbKey && !aiScope()?.noFallback) {
    out.push({
      name: "fallback",
      base: fbBase.replace(/\/+$/, ""),
      key: fbKey,
      model: env("AISTACK_FALLBACK_MODEL") ?? DEFAULT_MODEL,
      reasoningEffort: env("AISTACK_FALLBACK_REASONING_EFFORT"),
    });
  }
  return out;
}

// ---- Queue -----------------------------------------------------------------
// Every AI request waits for a slot, so a busy Mac mini gets a steady line of
// work instead of a burst it answers with 503s. Slots are handed out in arrival
// order (FIFO).
// ponytail: in-process queue, so requests waiting at a restart are lost (each
// caller already treats null as "no suggestion", and embeddings are refilled by
// the digest backfill). Move to a DB-backed job table if lost triage matters.
// Two lines: live work (a customer chatting, a teammate clicking) and
// background work (the reviewer's heartbeat, imported reviews, synced tickets,
// refilled embeddings: lib/ai/scope). A freed slot always goes to live work
// first, and background work starts only when no live request waits, so it
// never slows a person by more than the one call already running.
// On globalThis: Next builds server actions (someone clicks Ask) and routes
// (the crons) into separate copies of this module, and with a queue in each,
// neither would know that the other waits.
type Queue = { waiters: Array<() => void>; bgWaiters: Array<() => void>; active: number };
const q: Queue = ((globalThis as typeof globalThis & { __crumbAiQueue?: Queue }).__crumbAiQueue ??=
  { waiters: [], bgWaiters: [], active: 0 });

function concurrency(): number {
  const n = Number(env("AISTACK_CONCURRENCY"));
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
}

async function acquire(background = false): Promise<void> {
  if (q.active < concurrency() && (!background || q.waiters.length === 0)) {
    q.active++;
    return;
  }
  await new Promise<void>((resolve) => (background ? q.bgWaiters : q.waiters).push(resolve));
}

function release(): void {
  const next = q.waiters.shift() ?? q.bgWaiters.shift();
  if (next) next(); // hand the slot straight on; `active` stays the same
  else q.active--;
}

// Queue depth and running requests. `waiting` counts live work only; the
// reviewer stops its run when live work waits.
export function aiQueueStats(): { active: number; waiting: number; background: number } {
  return { active: q.active, waiting: q.waiters.length, background: q.bgWaiters.length };
}

// For AI work on the same machine that isn't a chat or embedding call (speech
// to text, lib/ai/transcribe): it waits its turn in the same line, so two
// models never run at once.
export async function inAiLine<T>(fn: () => Promise<T>): Promise<T> {
  await acquire(!!aiScope()?.background);
  try { return await fn(); } finally { release(); }
}

// ---- Retry -----------------------------------------------------------------
// A busy, restarting or briefly offline server answers 408/429/5xx or does not
// answer at all. Those are retried with backoff until the deadline. Anything
// else (400 bad request, 401 bad key, 404 unknown model) will not fix itself,
// so that endpoint is skipped for this request.
const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504]);

function deadlineMs(): number {
  const n = Number(env("AISTACK_QUEUE_DEADLINE_MS"));
  return Number.isFinite(n) && n > 0 ? n : 10 * 60_000;
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function backoffMs(attempt: number, retryAfter: string | null): number {
  const ra = Number(retryAfter);
  if (Number.isFinite(ra) && ra > 0) return Math.min(ra * 1000, 60_000);
  const base = Number(env("AISTACK_RETRY_BASE_MS")) || 1000;
  return Math.min(base * 2 ** attempt, 30_000);
}

// POST `body(endpoint)` to `path` on each endpoint in order, retrying the
// retryable failures until the deadline. Returns the parsed JSON of the first
// 2xx answer, or null. Never throws.
export async function aiPost<T>(
  path: string,
  endpoints: AiEndpoint[],
  body: (ep: AiEndpoint) => object,
  opts: { timeoutMs: number; scope: string },
): Promise<{ data: T; endpoint: AiEndpoint } | null> {
  if (endpoints.length === 0) return null;
  let live = endpoints.slice();
  await acquire(!!aiScope()?.background);
  // The deadline starts at the front of the line: waiting in the queue never
  // expires a request, only failing to get an answer once it is its turn.
  const until = Date.now() + deadlineMs();
  try {
    for (let attempt = 0; live.length > 0; attempt++) {
      let retryAfter: string | null = null;
      for (const ep of live.slice()) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), Math.min(opts.timeoutMs, Math.max(until - Date.now(), 1)));
        try {
          const resp = await fetch(`${ep.base}${path}`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${ep.key}` },
            body: JSON.stringify(body(ep)),
            signal: ctrl.signal,
          });
          if (resp.ok) {
            if (attempt > 0 || ep.name !== "primary") {
              log.info("aistack request recovered", { scope: opts.scope, path, endpoint: ep.name, attempt });
            }
            return { data: (await resp.json()) as T, endpoint: ep };
          }
          log.error("aistack request failed", { scope: opts.scope, path, endpoint: ep.name, status: resp.status, attempt });
          if (!RETRYABLE.has(resp.status)) live = live.filter((e) => e !== ep);
          else retryAfter = resp.headers?.get?.("retry-after") ?? retryAfter;
        } catch (err) {
          log.error("aistack request error", { scope: opts.scope, path, endpoint: ep.name, attempt, err });
        } finally {
          clearTimeout(timer);
        }
      }
      const wait = backoffMs(attempt, retryAfter);
      if (live.length === 0 || Date.now() + wait >= until) break;
      await sleep(wait);
    }
    log.error("aistack request gave up", { scope: opts.scope, path });
    return null;
  } finally {
    release();
  }
}

// Single-turn chat completion. Returns the assistant message content, or null
// when no endpoint is configured or every endpoint failed until the deadline.
// Callers treat null as "no suggestion" and never throw (AI is best-effort).
//
// `guard` is required (lib/ai/guard.ts): the one the prompt wrapped its
// outside text with, so the answer is cleaned against it. "self" is only for
// Crumb Line, whose turn loop runs its own, stricter checks (lib/line/turn.ts);
// tests/unit/ai-guard.test.ts fails if anything else uses it.
export async function aistackChat(
  prompt: string,
  opts: { maxTokens: number; temperature: number; scope: string; endpoints?: AiEndpoint[]; guard: Guard | "self" },
): Promise<string | null> {
  const res = await aiPost<{ choices?: Array<{ message?: { content?: string } }> }>(
    "/chat/completions",
    opts.endpoints ?? chatEndpoints(),
    (ep) => ({
      model: ep.model,
      max_tokens: opts.maxTokens,
      temperature: opts.temperature,
      // Portal extension: don't offer web_search/fetch_url. These are
      // classification/drafting calls; tool loops would add latency and
      // non-determinism for no benefit. Other servers ignore the field.
      tools_enabled: false,
      // Ollama maps "none" to thinking off for Qwen3.5, which otherwise spends
      // the small max_tokens caps on a <think> block.
      ...(ep.reasoningEffort ? { reasoning_effort: ep.reasoningEffort } : {}),
      messages: [{ role: "user", content: prompt }],
    }),
    { timeoutMs: attemptTimeoutMs(TIMEOUT_MS), scope: opts.scope },
  );
  if (!res) return null;
  // Reasoning models put thinking in message.reasoning (non-streaming), so
  // message.content is the final answer. Strip an inline <think> block too,
  // for servers that leave it in content.
  const raw = (res.data.choices?.[0]?.message?.content ?? "").replace(/<think>[\s\S]*?<\/think>/g, "");
  let text = noEmDash(raw.trim()).trim();
  if (text && opts.guard !== "self") {
    const c = cleanOutput(text, opts.guard, [prompt]);
    if (c.problems.length || opts.guard.tricks.size) {
      log.warn("ai guard", { scope: opts.scope, problems: c.problems, tricks: [...opts.guard.tricks] });
    }
    text = c.text;
  }
  return text || null;
}
