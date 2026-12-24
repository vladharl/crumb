import "server-only";
import { customerLocale } from "./i18n/locales";
import { and, eq, gte, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, workspaces, accounts, accountUsers, items, statusEvents } from "@crumb/db";
import { sendAccountDigest } from "@/lib/email";
import { WIDGET_SOURCE } from "@/lib/feedback/source";
import { originFromHeaders } from "@/lib/origin";
import { log } from "@/lib/log";

// Account digests: an opt-in recap to each customer account, weekly or
// monthly (workspaces.accountDigest; off by default). It goes to the account's
// people who sent feedback through the widget and still take status email,
// and lists only widget-sent requests, never ones the team logged from calls
// or tickets.
// With newsOnly (on by default), an account none of whose requests changed
// status during the period is skipped: no news, no email.
// Runs from the daily digest cron (app/api/v1/internal/digest).

export const ACCOUNT_DIGEST_DAYS = { weekly: 7, monthly: 30 } as const;
type Cadence = keyof typeof ACCOUNT_DIGEST_DAYS;
const PERIOD: Record<Cadence, "week" | "month"> = { weekly: "week", monthly: "month" };
const MAX_TITLES = 10;

// Widget-sent or legacy (NULL source) items: the ones Crumb may email about.
const notifiable = or(isNull(items.source), eq(items.source, WIDGET_SOURCE));

// A request merged into another one has that one's status and news, under the
// customer's own title (the other may be another customer's). Two of the
// account's requests that became one are listed once.
const main = alias(items, "main");
const isMain = eq(main.id, sql`coalesce(${items.mergedIntoId}, ${items.id})`);
type Line = { id: string; main: string; title: string };
function oncePerMain(rows: Line[]): string[] {
  const by = new Map<string, Line>();
  for (const r of rows) if (!by.has(r.main) || r.id === r.main) by.set(r.main, r);
  return [...by.values()].map(r => r.title);
}

export function isAccountDigestDue(lastSentAt: Date | null, cadence: Cadence, now: number): boolean {
  // A day of slack so a daily cron that runs a little early still sends.
  return !lastSentAt || now - lastSentAt.getTime() >= (ACCOUNT_DIGEST_DAYS[cadence] - 1) * 86_400_000 + 3_600_000;
}

export async function sendAccountDigests(now = Date.now()): Promise<{ sent: number; skipped: number }> {
  const wsRows = await db
    .select({ id: workspaces.id, name: workspaces.name, cadence: workspaces.accountDigest, newsOnly: workspaces.accountDigestNewsOnly, productUrl: workspaces.productUrl, accent: workspaces.accent, locale: workspaces.locale })
    .from(workspaces)
    .where(isNotNull(workspaces.accountDigest));
  const origin = originFromHeaders(new Headers());
  let sent = 0, skipped = 0;
  for (const ws of wsRows) {
    const cadence = ws.cadence as Cadence;
    if (!(cadence in ACCOUNT_DIGEST_DAYS)) continue;
    const since = new Date(now - ACCOUNT_DIGEST_DAYS[cadence] * 86_400_000);
    try {
      const accts = (await db.select({ id: accounts.id, name: accounts.name, digestSentAt: accounts.digestSentAt })
        .from(accounts).where(eq(accounts.workspaceId, ws.id)))
        .filter(a => isAccountDigestDue(a.digestSentAt, cadence, now));
      for (const a of accts) {
        const mine = and(eq(items.workspaceId, ws.id), eq(items.accountId, a.id), notifiable);
        if (ws.newsOnly) {
          const [moved] = await db.select({ n: sql<number>`1` }).from(statusEvents)
            .innerJoin(items, eq(statusEvents.itemId, sql`coalesce(${items.mergedIntoId}, ${items.id})`))
            .where(and(mine, isNotNull(statusEvents.fromStatus), gte(statusEvents.at, since))).limit(1);
          if (!moved) { skipped++; continue; }
        }
        const [shipped, moving] = await Promise.all([
          db.selectDistinct({ id: items.id, main: main.id, title: items.title }).from(items).innerJoin(main, isMain)
            .innerJoin(statusEvents, eq(statusEvents.itemId, main.id))
            .where(and(mine, eq(main.status, "shipped"), eq(statusEvents.toStatus, "shipped"), gte(statusEvents.at, since))),
          db.select({ id: items.id, main: main.id, title: items.title, status: main.status }).from(items).innerJoin(main, isMain)
            .where(and(mine, inArray(main.status, ["progress", "planned"]))),
        ]);
        const digest = {
          shipped: oncePerMain(shipped), // all of them: the subject says how many
          progress: oncePerMain(moving.filter(m => m.status === "progress")).slice(0, MAX_TITLES),
          planned: oncePerMain(moving.filter(m => m.status === "planned")).slice(0, MAX_TITLES),
        };
        if (!digest.shipped.length && !digest.progress.length && !digest.planned.length) { skipped++; continue; }

        // People who sent this account's widget feedback and still take status email.
        const people = await db.selectDistinct({ id: accountUsers.id, email: accountUsers.email, unsubToken: accountUsers.unsubToken, locale: accountUsers.locale })
          .from(accountUsers).innerJoin(items, eq(items.submitterId, accountUsers.id))
          .where(and(mine, eq(accountUsers.accountId, a.id), eq(accountUsers.notifyStatus, true),
            eq(accountUsers.unsubscribedAll, false), isNull(accountUsers.blockedAt)));
        let any = false;
        for (const p of people) {
          const ok = await sendAccountDigest({
            locale: customerLocale(p.locale, ws.locale), to: p.email, workspaceName: ws.name, accountName: a.name, period: PERIOD[cadence], ...digest,
            productUrl: ws.productUrl, accent: ws.accent,
            unsubscribeUrl: origin ? `${origin}/api/v1/unsubscribe?u=${p.id}&t=${p.unsubToken}&scope=status` : null,
          }).catch(() => false);
          if (ok) { sent++; any = true; }
        }
        // Marked once anyone was told (or there's nobody to tell), so the next one waits a full period.
        if (any || people.length === 0) await db.update(accounts).set({ digestSentAt: new Date(now) }).where(eq(accounts.id, a.id));
      }
    } catch (err) {
      log.error("account digest failed for a workspace", { scope: "crumb/account-digest", workspaceId: ws.id, err });
    }
  }
  log.info("account digest run", { scope: "crumb/account-digest", sent, skipped });
  return { sent, skipped };
}
