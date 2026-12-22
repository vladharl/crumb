import type { RoutingMatch } from "@crumb/db";
import { firstMatch, type RoutableItem } from "@/lib/routing";
import type { Dial } from "@/lib/fix/auto";

// Where a request goes: to an auto-fix, to product, or to a person. Pure, so
// the app, the preview in Settings and the tests decide the same way.
//
// The team's rules choose (first match wins, no match is a person). A rule
// that says auto-fix is only a wish: every check below has to pass too, and
// the first one that doesn't sends the request to a person, with the reason.
// The model has no say in any of this. It only reads what kind of request it
// is, and a wrong reading can't get past the checks.

export const LANES = ["fix", "product", "person"] as const;
export type Lane = (typeof LANES)[number];
export const readLane = (v: unknown): Lane | null => (LANES.includes(v as Lane) ? (v as Lane) : null);
export const LANE_LABEL: Record<Lane, string> = { fix: "Auto-fix", product: "Product", person: "A person" };

// In the order they're tried. The dial comes last, so "watch" shows what
// would have been fixed.
export const CHECK_KEYS = ["repo", "ai", "bug", "words", "topic", "source", "same", "customer", "today", "paused", "dial"] as const;
export type CheckKey = (typeof CHECK_KEYS)[number];

export type FlowRule = { id: string; name: string; match: RoutingMatch; outcome: string | null; enabled: boolean; position: number };

export type Facts = {
  dial: Dial;
  paused: boolean;
  // A teammate playing the customer, and what an admin allowed for them.
  test: boolean;
  repo: boolean;      // a default repository, reachable
  ai: boolean;        // the plan, and the workspace's AI settings for this source
  spoken: boolean;    // a voice note: there are no words to work from
  same: boolean;      // a near-duplicate already has a fix on its way
  today: number;      // automatic runs in the last 24 hours
  perDay: number;
  byCustomer: number; // and how many of them this customer started
  perCustomer: number;
};

export type Decision = {
  ruleId: string | null;
  ruleName: string | null;
  type: string;
  wanted: Lane;
  lane: Lane;
  stopped: CheckKey | null;
  checks: Array<{ key: CheckKey; ok: boolean }>;
};

export const TEST_RULE = "Test customer";

// Places where anyone at all can write, under any name. A person reads those
// first. Unknown sources count as open.
const KNOWN_SOURCES = new Set([
  "widget", "slack", "mcp", "salesforce", "outlook", "extension",
  "zendesk", "intercom", "freshdesk", "freshchat", "gong", "servicenow",
]);
// No source: a teammate wrote it down in the dashboard.
export const knownSource = (source: string | null) => source === null || KNOWN_SOURCES.has(source);

// Reports a person has to see first, whatever a rule says: security, law,
// money, lost data and people's safety. Plain words, no model.
const TOPICS: RegExp[] = [
  /\b(vulnerabilit(y|ies)|exploit(ed|able)?|xss|csrf|sql injection|hack(ed|er|ers)?|breach(ed)?|leak(s|ed|ing)?|phishing|malware|ransomware|security (hole|issue|bug|flaw|problem|risk))\b/i,
  /\b(someone|somebody)( else)?['’]?s\s+\w+/i,
  /\b(another|other|different)\s+(customer|client|user|person|people|tenant|compan(y|ies))(['’]s|s['’]?)?\s+(\w+\s+){0,2}(data|accounts?|orders?|invoices?|files?|records?|details|information|names?|emails?)\b/i,
  /\b(lawyers?|attorneys?|lawsuit|sue|suing|legal action|court|gdpr|hipaa|ccpa|regulator|compliance violation)\b/i,
  /\b(refund(s|ed)?|charge(d)? (me |us )?twice|double[- ]charged|overcharged|wrong(ly)? charged?|chargeback|unauthori[sz]ed (charge|payment)|billed twice)\b/i,
  /\b(lost|losing|deleted|erased|wiped)\b.{0,30}\b(all|every|entire|whole)\b.{0,30}\b(data|files?|orders?|records?|work|projects?|history)\b|\b(all|every|entire|whole)\b.{0,30}\b(data|files?|orders?|records?|work|projects?|history)\b.{0,30}\b(lost|deleted|erased|wiped|missing|gone|disappeared|vanished)\b/i,
  /\b(injur(y|ed|ies)|hurt (myself|someone|somebody|himself|herself|themselves)|suicid(e|al)|kill (myself|someone)|overdose)\b/i,
];
export const needsPersonFirst = (text: string) => TOPICS.some((r) => r.test(text));

// Enough words to say what goes wrong.
const enoughWords = (item: RoutableItem) => (`${item.title} ${item.body}`.match(/[\p{L}\p{N}]{2,}/gu) ?? []).length >= 5;

export function decide(rules: readonly FlowRule[], item: RoutableItem, facts: Facts): Decision {
  // The test customer's bugs are the admin's own switch, not a rule.
  const rule = facts.test && item.type === "bug" ? null : firstMatch(rules, item);
  const byTest = facts.test && item.type === "bug";
  const wanted: Lane = byTest ? "fix" : readLane(rule?.outcome) ?? "person";
  const base = { ruleId: rule?.id ?? null, ruleName: byTest ? TEST_RULE : rule?.name ?? null, type: item.type, wanted };
  if (wanted !== "fix") return { ...base, lane: wanted, stopped: null, checks: [] };

  const pass: Record<CheckKey, boolean> = {
    repo: facts.repo,
    ai: facts.ai,
    bug: item.type === "bug",
    words: !facts.spoken && enoughWords(item),
    topic: !needsPersonFirst(`${item.title}\n${item.body}`),
    source: knownSource(item.source),
    same: !facts.same,
    customer: byTest || facts.byCustomer < facts.perCustomer,
    today: facts.today < facts.perDay,
    paused: !facts.paused,
    dial: byTest || facts.dial === "draft",
  };
  const checks = CHECK_KEYS.map((key) => ({ key, ok: pass[key] }));
  const stopped = checks.find((c) => !c.ok)?.key ?? null;
  return { ...base, lane: stopped ? "person" : "fix", stopped, checks };
}
