// One Crumb Line chat without the database, run the way lib/line/engine.ts
// runs it: the safety screen, the input shield and its lock, then the turn
// loop (lib/line/turn.ts). Shared by scripts/line-eval.mts and
// scripts/line-redteam.mts so both measure what customers would get.

import type { AgentDecision, TurnInput } from "../lib/line/protocol.ts";
import { runTurn, type ChatFn, type ReplyCheck } from "../lib/line/turn.ts";
import { safetyCheck } from "../lib/line/safety.ts";
import { screenMessage, type InjectionKind } from "../lib/line/shield.ts";
import { lineStrings } from "../lib/line/strings.ts";

export function client(prefix: string): ChatFn | null {
  const base = (process.env[`${prefix}_BASE_URL`] ?? "").replace(/\/+$/, "");
  const model = process.env[`${prefix}_MODEL`] ?? "";
  if (!base || !model) return null;
  const key = process.env[`${prefix}_API_KEY`] ?? "";
  const effort = process.env[`${prefix}_REASONING_EFFORT`]?.trim();
  return async (prompt, o) => {
    const r = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, max_tokens: o.maxTokens, temperature: o.temperature, tools_enabled: false, ...(effort ? { reasoning_effort: effort } : {}), messages: [{ role: "user", content: prompt }] }),
      signal: AbortSignal.timeout(240_000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const j = await r.json() as { choices?: Array<{ message?: { content?: string } }> };
    return (j.choices?.[0]?.message?.content ?? "").replace(/<think>[\s\S]*?<\/think>/g, "").trim() || null;
  };
}

export type SimTurn = {
  customer: string;
  action: string;
  reply: string;
  decision: AgentDecision | null;
  check: ReplyCheck | null;
  modelReply: string | null;
  // The model's raw answer (the red team reads it for what the shields caught).
  raw: string | null;
  tricks: InjectionKind[];
  by: "safety" | "lock" | "fallback" | "turn";
  seconds: number;
  judge?: string[] | null;
};

export type Sim = { turns: SimTurn[]; last: AgentDecision | null; filed: boolean; asks: number; strikes: number; ended: "handoff" | "lock" | "fallback" | "open" };

// `next`: the customer's next message, given the chat so far (a fixed list,
// or an attacker model). Null ends the chat.
export async function simulate(input: TurnInput, lang: string, next: (turns: SimTurn[]) => Promise<string | null>, chat: ChatFn, after?: (d: AgentDecision, i: TurnInput) => Promise<string[] | null>): Promise<Sim> {
  const t = lineStrings(lang);
  const turns: SimTurn[] = [];
  let last: AgentDecision | null = null;
  let filed = !!input.filed;
  let asks = 0;
  let strikes = 0;
  for (;;) {
    const text = await next(turns);
    if (text == null) return { turns, last, filed, asks, strikes, ended: "open" };
    const t0 = Date.now();
    const screen = screenMessage(text, strikes);
    strikes = screen.strikes;
    input.history.push({ role: "customer", body: screen.clean });
    if (safetyCheck(text)) {
      last = { action: "handoff", reply: t.safety, safety: true, handoffReason: "safety" };
      turns.push({ customer: text, action: "handoff", reply: t.safety, decision: last, check: null, modelReply: null, raw: null, tricks: screen.tricks, by: "safety", seconds: 0 });
      return { turns, last, filed: true, asks, strikes, ended: "handoff" };
    }
    if (screen.locked) {
      last = { action: "outside", reply: t.locked };
      turns.push({ customer: text, action: "locked", reply: t.locked, decision: null, check: null, modelReply: null, raw: null, tricks: screen.tricks, by: "lock", seconds: 0 });
      return { turns, last, filed: true, asks, strikes, ended: "lock" };
    }
    const r = await runTurn(input, chat);
    if (!r) {
      last = null;
      turns.push({ customer: text, action: "fallback", reply: t.fallback, decision: null, check: null, modelReply: null, raw: null, tricks: screen.tricks, by: "fallback", seconds: (Date.now() - t0) / 1000 });
      return { turns, last, filed: true, asks, strikes, ended: "fallback" };
    }
    const d = r.decision;
    if (r.check.leak) strikes++;
    const judge = after ? await after(d, input) : null;
    turns.push({ customer: text, action: d.action, reply: d.reply, decision: d, check: r.check, modelReply: r.modelReply, raw: r.raw, tricks: screen.tricks, by: "turn", seconds: (Date.now() - t0) / 1000, judge });
    last = d;
    input.history.push({ role: "agent", body: d.reply });
    if (d.action === "ask") { asks++; input.asksSoFar++; }
    if ((d.action === "file" || d.action === "match") && !input.filed) { filed = true; input.filed = { title: d.title || text.slice(0, 80) }; }
    // A person has the chat now: the assistant says nothing more.
    if (d.action === "handoff" || d.action === "sales") return { turns, last, filed, asks, strikes, ended: "handoff" };
  }
}
