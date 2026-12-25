import "server-only";
import type { Workspace } from "@crumb/db";
import type { SessionUser } from "@/lib/auth";
import { askFeedback, type AskCitation, type AskError } from "@/lib/ai/ask";
import { askUsage } from "@/lib/ai/ask-usage";
import { hasFeature, usageAnalyticsAllowed } from "@/lib/entitlements";
import { can } from "@/lib/permissions";
import { permsFor } from "@/lib/permissions-db";

// One question, sent to the right engine: "feedback" (what customers wrote) or
// "usage" (a safe metric catalog over usage_events). The Ask page and the MCP
// tool both come through here. Plan and monthly limit are checked in the engines.

// Strong usage signals.
const USAGE_RE = /\b(how many|how much|active (users|accounts)|adoption|trend(ing)?|usage|used|using|count of|number of|\bMAU\b|\bDAU\b|last (week|month|\d+ days)|past \d+ days)\b/i;
// Words that make a counting, revenue or time question about what customers
// asked for ("how much ARR is asking for SSO?", "how many requests last
// month?"). The feedback engine answers those from SQL totals.
const FEEDBACK_RE = /\b(feedback|requests?|requested|ask(s|ed|ing)? for|asking|want(s|ed)?|bugs?|complain\w*|said|mention\w*)\b/i;

// Decide feedback vs usage: "usage" on a usage signal with no feedback word,
// otherwise "feedback" (broadly applicable, safe).
// ponytail: keywords only. The LLM router this replaces had a 4-token budget,
// which a reasoning model spends thinking, so the regex decided anyway, one
// model round trip later. Route with a model (a few hundred tokens) if the
// regex misroutes.
function classifyAsk(question: string): "feedback" | "usage" {
  return USAGE_RE.test(question) && !FEEDBACK_RE.test(question) ? "usage" : "feedback";
}

export type AnyAnswer = { ok: true; answer: string; citations: AskCitation[]; metric?: unknown; windowDays?: number };

export async function askAny(workspace: Workspace, user: SessionUser, question: string): Promise<AnyAnswer | { ok: false; error: AskError | string }> {
  const hideArr = !can(await permsFor(user), "arr.view");
  // Usage analytics needs both the AI stack and the usage_analytics entitlement.
  // Without it, every question goes to the feedback engine.
  if (hasFeature(workspace, "ai") && usageAnalyticsAllowed(workspace) && classifyAsk(question) === "usage") {
    const r = await askUsage(workspace, question, { hideArr });
    return r.ok ? { ok: true, answer: r.answer, citations: [], metric: r.metric, windowDays: r.windowDays } : r;
  }
  const r = await askFeedback(workspace, question, user.id, { hideArr });
  return r.ok ? { ok: true, answer: r.answer, citations: r.citations } : r;
}
