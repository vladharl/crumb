import type { RoutingMatch } from "@crumb/db";

// Routing rule matching, kept pure so tests and the Settings preview share it.
// A rule matches when every condition it sets matches (an empty list is "any").
// Lists within one condition are "any of".

export type RoutableItem = {
  title: string;
  body: string;
  type: string;
  source: string | null;
  // The request's product map node and every node above it.
  areaPath: readonly string[];
};

export const RULE_LIMIT = 50;
export const KEYWORD_LIMIT = 20;
export const ITEM_TYPES = ["bug", "idea", "question", "integration"] as const;

const words = (s: string) => s.toLowerCase();

function keywordHit(text: string, keyword: string): boolean {
  const k = keyword.trim().toLowerCase();
  if (!k) return false;
  // Whole words or phrases, so "pos" doesn't match "post".
  const esc = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\p{L}\\p{N}])${esc}($|[^\\p{L}\\p{N}])`, "u").test(text);
}

export function ruleMatches(match: RoutingMatch, item: RoutableItem): boolean {
  const { areaIds = [], keywords = [], types = [], sources = [] } = match;
  if (types.length && !types.includes(item.type)) return false;
  if (sources.length && !sources.includes(item.source ?? "widget")) return false;
  if (areaIds.length && !areaIds.some(a => item.areaPath.includes(a))) return false;
  if (keywords.length) {
    const text = words(`${item.title}\n${item.body}`);
    if (!keywords.some(k => keywordHit(text, k))) return false;
  }
  return true;
}

/** The first enabled rule, in order, that matches. */
export function firstMatch<R extends { match: RoutingMatch; enabled: boolean; position: number }>(
  rules: readonly R[], item: RoutableItem,
): R | null {
  return [...rules].sort((a, b) => a.position - b.position).find(r => r.enabled && ruleMatches(r.match, item)) ?? null;
}

/** A rule with no conditions catches everything; Settings warns about it. */
export const matchesEverything = (m: RoutingMatch) =>
  !m.areaIds?.length && !m.keywords?.length && !m.types?.length && !m.sources?.length;

/** Parses the keyword box: commas or new lines between keywords. */
export function parseKeywords(s: string): string[] {
  return [...new Set(s.split(/[,\n]/).map(k => k.trim()).filter(Boolean))].slice(0, KEYWORD_LIMIT);
}

/** When the first reply falls due, or null when the request has no target. */
export function replyDue(createdAt: Date, hours: number | null): Date | null {
  return hours && hours > 0 ? new Date(createdAt.getTime() + hours * 3_600_000) : null;
}

/** Which reminder is due now: 1 due soon (80% of the window gone), 2 overdue, 0 none. */
export function reminderStage(createdAt: Date, dueAt: Date, now: number): 0 | 1 | 2 {
  if (now >= dueAt.getTime()) return 2;
  const window = dueAt.getTime() - createdAt.getTime();
  return now >= createdAt.getTime() + window * 0.8 ? 1 : 0;
}
