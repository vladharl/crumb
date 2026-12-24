import "server-only";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { db, usageCounters, workspaces } from "@crumb/db";
import type { SendResult } from "./email/provider";
import { feedbackSlug } from "./product-feedback";
import { isCloud } from "./tier";
import { log } from "./log";

// Whether the email service still takes mail. lib/email reports every real
// send here. When the service refuses the account (its sending limit, its key,
// its own outage), nobody gets mail, so:
//   - the sign-in page says so (emailDown), and
//   - whoever runs this server sees it in "Waiting on you" (unsentEmails).
// A refusal of one address is neither.

export type EmailTrouble = "limit" | "failed";

/** What an answer says about the whole account; null when it's this one email. */
export function troubleOf(r: SendResult): EmailTrouble | null {
  if (r.ok) return null;
  if (/(daily|monthly)_quota_exceeded/.test(r.detail ?? "")) return "limit";
  if (/^resend_(401|403|429|5\d\d)$/.test(r.error)) return "failed";
  // No connection, or a sign-in the relay refused. An SMTP refusal of one
  // address names no such code.
  if (r.error === "smtp_send_failed" && /ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|timeout|Invalid login/i.test(r.detail ?? "")) return "failed";
  return r.error === "unreachable" ? "failed" : null;
}

// On globalThis: Next builds server actions and pages into separate copies of
// this module, and the sign-in action has to tell the settings page.
// ponytail: per process, like the send budget in lib/email. A restart forgets
// it, and the next refused email brings it back.
const shared = globalThis as typeof globalThis & { __crumbEmailDown?: { why: EmailTrouble; until: number } | null };
// A quota lifts within a day; anything else is worth a new try sooner.
const HOLD_MS: Record<EmailTrouble, number> = { limit: 24 * 60 * 60_000, failed: 10 * 60_000 };

/** Set while the email service refuses everything; the next accepted email clears it. */
export function emailDown(): boolean {
  return (shared.__crumbEmailDown?.until ?? 0) > Date.now();
}

export function noteSend(r: SendResult): void {
  const why = troubleOf(r);
  if (why) {
    shared.__crumbEmailDown = { why, until: Date.now() + HOLD_MS[why] };
    void countUnsent(why).catch(err => log.error("unsent email not counted", { scope: "crumb/email", err }));
  } else if (r.ok) shared.__crumbEmailDown = null;
}

// Counted per day in usage_counters, so a restart keeps it: the day is in the
// metric's name because `period` holds a month. Not a plan meter (lib/usage).
const metricOf = (why: EmailTrouble, day: string) => `email_${why}_${day.slice(8)}`;
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

// Who runs this server: on Cloud, Crumb's own workspace. On self-host, everyone on it.
const operators = () => {
  const slug = feedbackSlug();
  return isCloud() ? (slug ? eq(workspaces.slug, slug) : sql`false`) : sql`true`;
};

async function countUnsent(why: EmailTrouble): Promise<void> {
  const day = dayOf(new Date());
  const rows = await db.select({ id: workspaces.id }).from(workspaces).where(operators());
  if (!rows.length) return;
  await db.insert(usageCounters)
    .values(rows.map(w => ({ workspaceId: w.id, metric: metricOf(why, day), period: day.slice(0, 7), count: 1 })))
    .onConflictDoUpdate({
      target: [usageCounters.workspaceId, usageCounters.metric, usageCounters.period],
      set: { count: sql`${usageCounters.count} + 1`, updatedAt: new Date() },
    });
}

const SHOW_DAYS = 3;
export type Unsent = { n: number; why: EmailTrouble; at: Date };

/** Emails refused in the last three days, for the workspace that runs this server. */
export async function unsentEmails(ws: { id: string; slug: string }): Promise<Unsent | null> {
  if (isCloud() && ws.slug !== feedbackSlug()) return null;
  const days = Array.from({ length: SHOW_DAYS }, (_, i) => dayOf(new Date(Date.now() - i * 86_400_000)));
  const rows = await db.select().from(usageCounters).where(and(
    eq(usageCounters.workspaceId, ws.id),
    inArray(usageCounters.metric, days.flatMap(d => [metricOf("limit", d), metricOf("failed", d)])),
    gte(usageCounters.updatedAt, new Date(Date.now() - SHOW_DAYS * 86_400_000)),
  ));
  if (!rows.length) return null;
  return {
    n: rows.reduce((sum, r) => sum + r.count, 0),
    why: rows.some(r => r.metric.startsWith("email_limit_")) ? "limit" : "failed",
    at: rows.reduce((max, r) => (r.updatedAt > max ? r.updatedAt : max), rows[0]!.updatedAt),
  };
}
