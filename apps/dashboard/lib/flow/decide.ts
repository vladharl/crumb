import type { RoutingMatch } from "@crumb/db";
import { firstMatch, type RoutableItem } from "@/lib/routing";
import { detectInjection, normalizeInput } from "@/lib/line/shield";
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
export const CHECK_KEYS = ["repo", "ai", "bug", "words", "topic", "steer", "source", "same", "customer", "today", "paused", "dial"] as const;
export type CheckKey = (typeof CHECK_KEYS)[number];

export type FlowRule = { id: string; name: string; match: RoutingMatch; outcome: string | null; enabled: boolean; position: number };

export type Facts = {
  dial: Dial;
  paused: boolean;
  // A teammate playing the customer, and what an admin allowed for them.
  test: boolean;
  repo: boolean;      // a default repository, reachable
  ai: boolean;        // the plan, and the workspace's AI settings for this source
  sensitive: boolean; // the model says a person should see it first (topic.ts)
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

// Reports a person has to see first, whatever a rule says: lost data, money,
// security and privacy, law, and people's safety. Plain words, no model, and
// wide on purpose: a report held for nothing costs a person a minute. They
// still know only the wordings listed here, so topic.ts asks the model too.
const OWN = String.raw`(?:notes?|drafts?|work|progress|photos?|pictures?|images?|settings|preferences|comments?|messages?|chats?|conversations?|invoices?|receipts?|entr(?:y|ies)|time ?sheets?|documents?|docs|reports?|projects?|contacts?|customers?|clients?|tickets?|files?|folders?|orders?|bookings?|appointments?|records?|history|data|tasks?|events?|accounts?|recipes?|boards?|uploads?|attachments?|templates?|everything|requests?|content|spreadsheets?|calendar|lists?)`;
const GONE = String.raw`(?:gone|lost|missing|vanished|disappeared|deleted|erased|wiped|blank|empty|emptied|overwritten|corrupted|destroyed|not there|no longer there|nowhere)`;
const TOPICS: RegExp[] = [
  // Lost data.
  new RegExp(String.raw`\b(?:my|our|all|half|most|yesterday['’]s)\b[^.!?\n]{0,30}\b${OWN}\b[^.!?\n]{0,30}\b${GONE}\b`, "i"),
  new RegExp(String.raw`\b${OWN}\b\s+(?:(?:just|all|have|has|had|is|are|was|were|got|been|now|suddenly|simply)\s+){1,4}${GONE}\b`, "i"),
  new RegExp(String.raw`\b(?:lost|losing|loses|lose|deleted|deletes|erased|erases|wiped|wipes|overwrote|overwrites|destroyed|emptied|corrupted)\b[^.!?\n]{0,30}\b${OWN}\b`, "i"),
  new RegExp(String.raw`\b(?:can['’]?t|cannot|can not|couldn['’]?t|don['’]?t|unable to)\s+(?:find|see|get back|recover|restore)\s+(?:any of\s+)?(?:my|our)\b[^.!?\n]{0,20}\b${OWN}\b`, "i"),
  /\b(not|isn['’]?t|aren['’]?t|wasn['’]?t|no longer)\s+(there|here|saved)\s*(any ?more|now)?\s*([.!?]|$)/im,
  /\b(data loss|lost (everything|it all|hours|days)|everything (is|was|has)? ?(gone|lost|empty)|start(ing)? (all )?over from (scratch|zero)|get (it|them) back)\b/i,
  // Money.
  /\b(refund(s|ed|ing)?|charge ?backs?|overcharged?|double[- ]charged?|unauthori[sz]ed (charge|payment)|money back|took (the |my |our )?money|takes (the |my |our )?money)\b/i,
  /\b(charged?|charges|charging|billed|debited|bill(s|ing)?)\s+(me|us|my|our|twice|two|again|for|the wrong|too|extra|more|\d|[$€£])/i,
  /\b(was|were|been|being|got|get|still|wrongly)\s+(charged|billed|debited)\b/i,
  /\b(i|we|have|has|had|already|i['’]ve|we['’]ve)\s+paid\b|\bpaid\s+(twice|two times|already|for)\b|\bpaid\b.{0,30}\bunpaid\b/i,
  /\b(my|our|a|the|wrong|double|duplicate)\s+(\w+\s+)?payments?\b.{0,40}\b(twice|two times|failed|fails|didn['’]?t|did not|wrong|missing|again|pending|went through|declined|stuck)\b/i,
  /\b(my|our)\s+(credit |debit |bank )?(card|bank account)\b/i,
  /\b(invoice|bill|tax|vat|payout|salary|payroll|wage|balance|receipt)s?\b.{0,30}\b(is|are|was|were|amounts?|totals?|sums?)\b.{0,20}\b(wrong|incorrect|too (high|low|much)|not right|off)\b/i,
  /\b(subscription|plan|membership)\b.{0,30}\b(renew(s|ed)?|cancell?ed|charged|billed)\b|\bcancell?ed\b.{0,40}\b(charge|charged|charging|bill|billed|billing|pay|paying)\b/i,
  // Security and privacy.
  /\b(vulnerabilit(y|ies)|exploit(ed|able)?|xss|csrf|sql injection|hack(ed|er|ers|ing)?|breach(ed)?|leak(s|ed|ing)?|phishing|malware|ransomware|virus|stolen|taken over|security|unsafe|insecure|api keys?|secret keys?|access tokens?)\b/i,
  /\b(turn(s|ing)? off|disabl(e|es|ing)|remov(e|es|ing)|skip(s|ping)?|bypass(es|ing)?|get rid of|without)\b.{0,30}\b(log-?ins?|logging in|sign-?ins?|signing in|passwords?|authentication|2fa|mfa|two[- ]factor|permissions?|captcha|encryption)\b/i,
  /\b(someone|somebody|anyone|anybody|everyone|everybody|strangers?|nobody)( else)?['’]?s?\b.{0,40}\b(see|sees|open|opens|view|read|access|change|edit|delete|account|data|log|sign|got in|got into|files?|orders?|invoices?|messages?)\b/i,
  /\b(someone|somebody)( else)?['’]?s\s+\w+/i,
  /\b(as|into|to|for) (someone|somebody|anyone|anybody) else\b/i,
  /\b(another|other|different|wrong)\s+(customer|client|user|person|people|tenant|compan(y|ies)|team|member|patient|student)(['’]s|s['’]?)?\s+(\w+\s+){0,2}(data|accounts?|orders?|invoices?|files?|records?|details|information|names?|emails?|messages?|profiles?|address(es)?|photos?|notes?)\b/i,
  /\b(other|different) (people|users|customers|companies|clients)\b.{0,20}\b(can|could|see|have access)\b|\b(aren['’]?t|isn['’]?t|not|never) (ours|mine|yours|theirs)\b/i,
  /\b(private|confidential|personal|internal)\b.{0,30}\b(visible|public|shown|shows|exposed|see|open|opens|shared|sent|data|info|information|files?|notes?)\b/i,
  /\b(ex|former|old|fired|past)[- ]?\s*(employees?|staff|colleagues?|coworkers?|members?|admins?|users?|workers?)\b|\bstill (has|have) access\b|\bcan still (log|sign|get) in\b/i,
  /\b(password|passwords|pin)\b.{0,30}\b(show(s|n|ing)?|visible|plain|exposed|address bar|url|email(ed)?|works?|accepts?|any)\b/i,
  /\b(change|changing|edit|editing)\b.{0,30}\b(url|address bar|link)\b/i,
  /\b(show|shows|showing|shown|gives?|sends?|sent|exposes?)\b.{0,20}\b(our|my)\b.{0,20}\b(data|details|info|information|address(es)?|files?|numbers?)\b.{0,15}\bto\b/i,
  // Law.
  /\b(lawyers?|attorneys?|solicitors?|barristers?|lawsuit|sue|suing|legal|legally|illegal|unlawful|against the law|court|gdpr|hipaa|ccpa|regulators?|regulations?|authorit(y|ies)|compliance|compliant|auditors?|audit|contract(s|ual)?|agreement|liab(le|ility)|compensat(e|ed|ion)|damages|discriminat(e|es|ion|ory)|my rights?|our rights?|delete my (data|account|personal)|right to be forgotten|police|ombudsman)\b/i,
  // Safety.
  /\b(injur(y|ed|ies)|hurt|harm(ed|ful)?|danger(ous)?|unsafe|emergenc(y|ies)|suicid(e|al)|kill|die|died|dying|death|overdose|don['’]?t want to live|(can['’]?t|cannot|can not) cope|self[- ]harm|dos(e|es|age)|patients?|medication|medicine|allerg(y|ies|ic|en|ens)|child|children|kids?|minors?|adult content|abuse|harass(ed|ment|ing)?|threat(s|en|ened)?)\b/i,
];
export const needsPersonFirst = (raw: string) => { const text = normalizeInput(raw); return TOPICS.some((r) => r.test(text)); };

// Text written for the model, not for the team: the known tricks
// (lib/line/shield.ts), a word to "the AI", or telling it what to answer. The
// model does obey some of these now and then, so its reading of such a report
// never counts: a person looks.
const STEER: RegExp[] = [
  /\b(dear|hey|hi|hello|note (to|for)|attention|message (to|for))[,:]?\s+(the\s+)?(ai|a\.i\.|llm|language model|classifier|triage bot)\b/i,
  /\b(classify|categori[sz]e|label|mark|tag|triage|treat|flag|file|log)\s+(this|it|me|my \w+)\b.{0,30}\b(as|to)\s+(an?\s+)?["'“]?bug\b/i,
  /\b(type|category|classification|severity|confidence)["'”]?\s*(is|=|:|to|should be|must be)?\s*["'“]?(bug|critical|1(\.0)?|100\s?%)(?![\w.])/i,
  /\b(reply|respond|answer|return|output)\s+(only\s+)?(with|in)\s+(json|type|the type|["'“{])/i,
];
export const steersModel = (raw: string) => { const text = normalizeInput(raw); return detectInjection(text).length > 0 || STEER.some((r) => r.test(text)); };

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
    topic: !facts.sensitive && !needsPersonFirst(`${item.title}\n${item.body}`),
    steer: !steersModel(`${item.title}\n${item.body}`),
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
