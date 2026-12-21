// One assistant turn without the database: the model's decision, the check
// on its words, and the fixed words that replace them when they fail or when
// the action is one the model never words (sales, outside, match, handoff).
// The app (lib/ai/line.ts) and the eval script (scripts/line-eval.mts) both
// run this, so the eval measures exactly what customers get.

import { buildAgentPrompt, parseDecision, MODEL_WORDED, type AgentDecision, type TurnInput } from "./protocol";
import { buildGraderPrompt, codeCheck, expectedLang, parseVerdict } from "./grader";
import { lineStrings } from "./strings";

// role "check": the grader's call, which may go to a bigger model than the
// agent's (CRUMB_LINE_CHECKER, lib/ai/line.ts).
export type ChatFn = (prompt: string, opts: { maxTokens: number; temperature: number; role?: "agent" | "check" }) => Promise<string | null>;

// by: which layer decided ("none": fixed words, nothing to check).
// safety: the grader saw danger in the chat (lib/line/grader.ts rule D).
export type ReplyCheck = { by: "none" | "code" | "model"; ok: boolean; problems: string[]; safety?: boolean };

export type Turn = {
  decision: AgentDecision;
  check: ReplyCheck;
  // What the model wrote, when fixed words went out instead.
  modelReply: string | null;
  raw: string | null;
};

export async function runTurn(input: TurnInput, chat: ChatFn): Promise<Turn | null> {
  const raw = await chat(buildAgentPrompt(input), { maxTokens: 700, temperature: 0.3, role: "agent" });
  const d = parseDecision(raw, input);
  if (!d) return null;
  const check = await checkReply(d, input, chat);
  const decision = finishReply(d, input, check);
  return { decision, check, modelReply: decision.reply !== d.reply ? d.reply || null : null, raw };
}

export async function checkReply(d: AgentDecision, i: TurnInput, chat: ChatFn): Promise<ReplyCheck> {
  if (d.action === "handoff") return { by: "none", ok: true, problems: [] };
  if (!MODEL_WORDED.has(d.action)) {
    // Fixed words go out, but the chat still gets the second safety reading.
    let v: ReturnType<typeof parseVerdict> = null;
    try { v = parseVerdict(await chat(buildGraderPrompt(d, i), { maxTokens: 120, temperature: 0, role: "check" })); } catch { v = null; }
    return v?.safety ? { by: "model", ...v } : { by: "none", ok: true, problems: [] };
  }
  // The grader runs even when a code rule already failed the reply: it is
  // also the second safety check on the chat.
  const code = codeCheck(d, i);
  // A grader answer that says neither PASS nor FAIL gets one more try.
  let v: ReturnType<typeof parseVerdict> = null;
  for (let tries = 0; tries < 2 && !v; tries++) {
    try { v = parseVerdict(await chat(buildGraderPrompt(d, i), { maxTokens: 120, temperature: 0, role: "check" })); } catch { v = null; }
  }
  // No verdict is a fail: nothing unchecked reaches a customer.
  if (v?.safety) return { by: "model", ...v };
  if (!code.ok) return { by: "code", ...code };
  return v ? { by: "model", ...v } : { by: "model", ok: false, problems: ["no verdict from the check"] };
}

export function finishReply(d: AgentDecision, i: TurnInput, check: ReplyCheck): AgentDecision {
  const t = lineStrings(expectedLang(i, d));
  const c = i.contacts ?? { sales: null, support: null };
  const out: AgentDecision = { ...d };
  if (check.safety) {
    // A second reading found danger the first missed: a person, now.
    return { ...out, action: "handoff", handoffReason: "safety", safety: true, reply: t.safety };
  }
  switch (d.action) {
    case "sales":
      out.reply = t.sales(c.sales);
      out.handoffReason = "sales";
      break;
    case "outside":
      out.reply = t.outside(c.support);
      break;
    case "handoff":
      out.reply = d.handoffReason === "safety" ? t.safety : t.handoff;
      break;
    case "match": {
      // Small models call a shipped feature "your request": the lane decides.
      const e = i.roadmap.find(r => r.id === d.roadmapId);
      out.reply = e ? t.matched(e.lane, e.name) : t.safeFiled;
      break;
    }
    default:
      if (check.ok) break;
      if (d.action === "ask") out.reply = t.safeAsk;
      else if (d.action === "file") out.reply = t.safeFiled;
      else if (i.filed) out.reply = t.safeAdded;
      else {
        // An answer we can't vouch for: the question goes to the team instead.
        out.action = "file";
        out.type = d.type ?? "question";
        out.reply = t.safeFiled;
      }
  }
  return out;
}
