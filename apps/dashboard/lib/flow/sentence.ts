import type { RoutingMatch } from "@crumb/db";
import { matchesEverything } from "@/lib/routing";

// A rule in plain words: "Bugs in Mail from Zendesk or Intercom that mention
// refund". Client-safe, so the list, the editor and the log say the same.

export type Opt = { value: string; label: string };

export const TYPE_OPTIONS: Opt[] = [
  { value: "bug", label: "Bug" }, { value: "idea", label: "Idea" },
  { value: "question", label: "Question" }, { value: "integration", label: "Integration" },
];
const PLURAL: Record<string, string> = { bug: "Bugs", idea: "Ideas", question: "Questions", integration: "Integration requests" };

export const SOURCE_OPTIONS: Opt[] = [
  { value: "widget", label: "Widget" }, { value: "email", label: "Email" }, { value: "slack", label: "Slack" },
  { value: "portal", label: "Ideas portal" }, { value: "salesforce", label: "Salesforce" }, { value: "zendesk", label: "Zendesk" }, { value: "outlook", label: "Outlook" },
  { value: "intercom", label: "Intercom" }, { value: "freshdesk", label: "Freshdesk" }, { value: "gong", label: "Gong" },
  { value: "github", label: "GitHub" }, { value: "discord", label: "Discord" }, { value: "line", label: "Chat assistant" }, { value: "extension", label: "Browser extension" },
  { value: "mcp", label: "AI assistant (MCP)" }, { value: "import", label: "Import" },
];

export const labelOf = (opts: readonly Opt[], v: string | null | undefined) => opts.find(o => o.value === v)?.label ?? null;

/** "a", "a or b", "a, b or c". */
export function orList(parts: string[]): string {
  return parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} or ${parts[parts.length - 1]}`;
}

export function ruleWhen(m: RoutingMatch, areas: readonly Opt[]): string {
  if (matchesEverything(m)) return "Every new request";
  const what = m.types?.length ? m.types.map((t, i) => i ? (PLURAL[t] ?? t).toLowerCase() : PLURAL[t] ?? t) : ["Requests"];
  return [
    orList(what),
    m.areaIds?.length ? `in ${orList(m.areaIds.map(a => labelOf(areas, a) ?? "a removed area"))}` : "",
    m.sources?.length ? `from ${orList(m.sources.map(s => labelOf(SOURCE_OPTIONS, s) ?? s))}` : "",
    m.keywords?.length ? `that mention ${orList(m.keywords)}` : "",
  ].filter(Boolean).join(" ");
}

/** What a rule is called until someone names it: "Bugs to Support". */
export function ruleName(m: RoutingMatch, to: string | null): string {
  const what = m.types?.length === 1 ? PLURAL[m.types[0]!] ?? "Requests"
    : m.keywords?.length ? m.keywords[0]!
    : m.sources?.length === 1 ? labelOf(SOURCE_OPTIONS, m.sources[0]) ?? "Requests"
    : "Requests";
  return `${what[0]!.toUpperCase()}${what.slice(1)}${to ? ` to ${to}` : ""}`.slice(0, 80);
}
