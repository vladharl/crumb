// Dashboards: a named set of Insights cards over one filter, optionally
// emailed on a schedule. Pure helpers, no DB.
import type { DashboardSchedule } from "@crumb/db";

export type CardKey =
  | "kpis" | "funnel" | "top" | "untold" | "trend" | "aging" | "oldest" | "spread" | "status"
  | "team" | "segment" | "statusArr" | "tier" | "topAccounts" | "shippedMonth" | "shippedList"
  | "themes" | "movers" | "mix" | "heatmap";

/** Every card a dashboard can hold, in the order the picker lists them. `arr`: needs arr.view. */
export const CARDS: ReadonlyArray<{ key: CardKey; label: string; arr?: boolean; wide?: boolean }> = [
  { key: "kpis", label: "Key numbers", wide: true },
  { key: "funnel", label: "From request to told" },
  { key: "top", label: "What should we build?" },
  { key: "untold", label: "Shipped, customer not told", wide: true },
  { key: "trend", label: "Requests over time", wide: true },
  { key: "aging", label: "Open requests by age" },
  { key: "oldest", label: "Waiting longest for a first reply" },
  { key: "spread", label: "Time to outcome, spread" },
  { key: "status", label: "Status breakdown" },
  { key: "team", label: "By teammate", wide: true },
  { key: "segment", label: "Reply speed by team", wide: true },
  { key: "statusArr", label: "ARR by status", arr: true },
  { key: "tier", label: "Requests by customer size", arr: true },
  { key: "topAccounts", label: "Top customers", arr: true, wide: true },
  { key: "shippedMonth", label: "Shipped ARR by month", arr: true },
  { key: "shippedList", label: "Shipped for customers" },
  { key: "themes", label: "Busiest areas" },
  { key: "movers", label: "Biggest changes" },
  { key: "mix", label: "By type and source" },
  { key: "heatmap", label: "Areas by week", wide: true },
];

export const CARD_LIMIT = 12;
export const DEFAULT_CARDS: CardKey[] = ["kpis", "funnel", "top", "trend"];
const KEYS = new Set<string>(CARDS.map(c => c.key));

/** Known keys only, no repeats, at most CARD_LIMIT; ARR cards dropped when the viewer can't see ARR. */
export function cleanCards(list: readonly string[], hideArr = false): CardKey[] {
  const out: CardKey[] = [];
  for (const k of list) {
    if (!KEYS.has(k) || out.includes(k as CardKey)) continue;
    if (hideArr && CARDS.find(c => c.key === k)?.arr) continue;
    out.push(k as CardKey);
    if (out.length >= CARD_LIMIT) break;
  }
  return out;
}

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function validTz(tz: string | undefined): string {
  if (!tz) return "UTC";
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return tz; } catch { return "UTC"; }
}

const SLACK_ID = /^[CG][A-Z0-9]{6,20}$/;

/** A Slack channel as the editor sends it, or null. */
export function cleanSlack(v: unknown): { id: string; name: string } | null {
  const c = v as { id?: unknown; name?: unknown } | null;
  if (!c || typeof c.id !== "string" || !SLACK_ID.test(c.id)) return null;
  const name = typeof c.name === "string" ? c.name.replace(/^#/, "").slice(0, 80) : "";
  return { id: c.id, name: name || c.id };
}

/** A schedule with every field in range; anything odd turns it off. */
export function cleanSchedule(s: Partial<DashboardSchedule> | null | undefined, members: ReadonlySet<string>): DashboardSchedule {
  const freq = s?.freq === "daily" || s?.freq === "weekly" ? s.freq : "off";
  if (freq === "off") return { freq: "off" };
  const hour = Number.isInteger(s?.hour) && s!.hour! >= 0 && s!.hour! <= 23 ? s!.hour! : 9;
  const weekday = Number.isInteger(s?.weekday) && s!.weekday! >= 0 && s!.weekday! <= 6 ? s!.weekday! : 1;
  const recipients = [...new Set((s?.recipients ?? []).filter(id => members.has(id)))].slice(0, 50);
  const slack = cleanSlack(s?.slack);
  if (!recipients.length && !slack) return { freq: "off" };
  return { freq, hour, tz: validTz(s?.tz), recipients, ...(slack ? { slack } : {}), ...(freq === "weekly" ? { weekday } : {}) };
}

/** Local weekday and hour of `now` in tz. */
export function localParts(now: Date, tz: string): { weekday: number; hour: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: validTz(tz), weekday: "short", hour: "numeric", hourCycle: "h23" }).formatToParts(now);
  const wd = parts.find(p => p.type === "weekday")?.value ?? "Sun";
  const hour = Number(parts.find(p => p.type === "hour")?.value ?? 0) % 24;
  return { weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(wd), hour };
}

/**
 * Due when the local hour has come (or passed, so a missed hourly run still
 * sends later that day) and nothing went out in this period yet.
 */
export function isDue(s: DashboardSchedule, lastSentAt: Date | null, now: Date): boolean {
  if (s.freq === "off" || (!s.recipients?.length && !s.slack)) return false;
  const { weekday, hour } = localParts(now, s.tz ?? "UTC");
  if (hour < (s.hour ?? 9)) return false;
  if (s.freq === "weekly" && weekday !== (s.weekday ?? 1)) return false;
  if (!lastSentAt) return true;
  // One send per day (or week): the last one must be older than this period's slot.
  const gap = now.getTime() - lastSentAt.getTime();
  return gap > (s.freq === "weekly" ? 6 : 0.5) * 86_400_000 && gap > (hour - (s.hour ?? 9) + 1) * 3_600_000;
}

/** "EST", "GMT+1" or "UTC": the zone's short name today. */
export function tzShort(tz: string, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: validTz(tz), timeZoneName: "short" }).formatToParts(now).find(p => p.type === "timeZoneName")?.value ?? tz;
  } catch { return tz; }
}

const pad = (h: number) => (h === 0 ? "12 AM" : h < 12 ? `${h} AM` : h === 12 ? "12 PM" : `${h - 12} PM`);
export const hourLabel = pad;

/** "Weekly, Monday 9 AM EST · 2 people · #product" or "Not sent". */
export function scheduleText(s: DashboardSchedule): string {
  if (s.freq === "off") return "Not sent";
  const at = `${pad(s.hour ?? 9)} ${tzShort(s.tz ?? "UTC")}`;
  const when = s.freq === "weekly" ? `Weekly, ${WEEKDAYS[s.weekday ?? 1]} ${at}` : `Daily, ${at}`;
  const n = s.recipients?.length ?? 0;
  const to = [n ? `${n} ${n === 1 ? "person" : "people"}` : null, s.slack ? `#${s.slack.name}` : null].filter(Boolean).join(" · ");
  return `${when} · ${to}`;
}

const TYPE_NAMES: Record<string, string> = { bug: "Bugs", idea: "Ideas", question: "Questions", integration: "Integration asks" };
const TIER_NAMES: Record<string, string> = { enterprise: "enterprise accounts", mid: "mid-market accounts", smb: "SMB accounts", none: "accounts without ARR" };

/** A short name for an Insights filter query: "Bugs from enterprise accounts", or null when it can't say. */
export function describeQuery(q: string): string | null {
  const p = new URLSearchParams(q);
  for (const k of ["t", "from", "to", "v", "split", "cmp", "seg", "rank"]) p.delete(k);
  if ([...p.keys()].length === 0) return "All requests";
  const known = new Set(["type", "tier", "source", "assignee"]);
  if ([...p.keys()].some(k => !known.has(k))) return null;
  let s = TYPE_NAMES[p.get("type") ?? ""] ?? "Requests";
  const tier = p.get("tier");
  if (tier && TIER_NAMES[tier]) s += ` from ${TIER_NAMES[tier]}`;
  const src = p.get("source");
  if (src) s += ` via ${src}`;
  const a = p.get("assignee");
  if (a === "me") s += " assigned to the owner";
  else if (a === "none") s += " with no assignee";
  else if (a) return null;
  return s;
}
