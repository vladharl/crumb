import "server-only";
import { and, desc, eq, gt, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, accounts, accountUsers, auditEvents, items, replaySessions, replies, sessions, usageEvents, workspaceUsers, type Workspace } from "@crumb/db";
import { feedbackSlug } from "./product-feedback";
import { CRUMB_PROVIDER } from "./product-customers";
import { isCloud } from "./tier";

// One person at a customer, for the dialog their row opens. Dates are ISO
// strings, and null means "not recorded".
export type PersonDetails = {
  id: string;
  name: string;
  /** Null for someone with no real address (a reserved .invalid placeholder). */
  email: string | null;
  phone: string | null;
  locale: string | null;
  /** When they were added to this list. */
  addedAt: string;
  /** Only for Crumb's own customers: the teammate's real dates in Crumb. */
  crumb: { joinedAt: string; lastSignInAt: string | null } | null;
  lastSeenAt: string | null;
  /** Their newest request or reply. Null: they never wrote. */
  lastWroteAt: string | null;
  requests: { shortId: string; title: string; status: string }[];
  replays: { id: string; shortId: string; title: string; startedAt: string }[];
};

const latest = (...ds: (Date | string | null | undefined)[]): string | null => {
  const ts = ds.filter(d => d != null).map(d => new Date(d!).getTime());
  return ts.length ? new Date(Math.max(...ts)).toISOString() : null;
};

// The teammate behind a person that lib/product-customers copied in. Only the
// workspace that collects feedback about Crumb gets this, only for people that
// sync linked, and only these two dates: another workspace must never learn
// anything about one it doesn't own.
async function crumbDates(ws: Pick<Workspace, "slug">, link: { person: string | null; provider: string | null; account: string | null }): Promise<PersonDetails["crumb"]> {
  if (!isCloud() || ws.slug !== feedbackSlug()) return null;
  if (link.provider !== CRUMB_PROVIDER || !link.person || !link.account) return null;
  const [u] = await db.select({ id: workspaceUsers.id, workspaceId: workspaceUsers.workspaceId, joinedAt: workspaceUsers.createdAt })
    .from(workspaceUsers)
    .where(and(sql`${workspaceUsers.id}::text = ${link.person}`, sql`${workspaceUsers.workspaceId}::text = ${link.account}`))
    .limit(1);
  if (!u) return null;
  // The security log keeps every sign-in. A session covers one from before it.
  const [[logged], [session]] = await Promise.all([
    db.select({ at: auditEvents.at }).from(auditEvents)
      .where(and(eq(auditEvents.workspaceId, u.workspaceId), eq(auditEvents.action, "auth.signed_in"), eq(auditEvents.actorId, u.id)))
      .orderBy(desc(auditEvents.at)).limit(1),
    db.select({ at: sessions.createdAt }).from(sessions)
      .where(eq(sessions.workspaceUserId, u.id)).orderBy(desc(sessions.createdAt)).limit(1),
  ]);
  return { joinedAt: u.joinedAt.toISOString(), lastSignInAt: latest(logged?.at, session?.at) };
}

const main = alias(items, "main");

export async function loadPerson(ws: Pick<Workspace, "id" | "slug">, id: string): Promise<PersonDetails | null> {
  const [p] = await db.select({
    id: accountUsers.id, name: accountUsers.name, email: accountUsers.email, phone: accountUsers.phone, locale: accountUsers.locale,
    createdAt: accountUsers.createdAt, lastSeenAt: accountUsers.lastSeenAt,
    link: { person: accountUsers.externalCrmId, provider: accounts.externalCrmProvider, account: accounts.externalCrmId },
  }).from(accountUsers).innerJoin(accounts, eq(accounts.id, accountUsers.accountId))
    .where(and(eq(accountUsers.workspaceId, ws.id), eq(accountUsers.id, id))).limit(1);
  if (!p) return null;

  const theirs = and(eq(items.workspaceId, ws.id), eq(items.submitterId, id));
  const [crumb, sent, [reply], [event], replays] = await Promise.all([
    crumbDates(ws, p.link),
    // A request merged into another one counts as that one, once, like the
    // number on the row.
    db.select({ shortId: main.shortId, title: main.title, status: main.status, at: sql<string>`max(${items.createdAt})` })
      .from(items).innerJoin(main, eq(main.id, sql`coalesce(${items.mergedIntoId}, ${items.id})`))
      .where(theirs).groupBy(main.id).orderBy(sql`max(${items.createdAt}) desc`),
    db.select({ at: replies.createdAt }).from(replies)
      .where(eq(replies.accountUserId, id)).orderBy(desc(replies.createdAt)).limit(1),
    // Product usage from before last_seen_at existed, or from an analytics
    // tool. The page sends the time, so one in the future doesn't count.
    db.select({ at: usageEvents.ts }).from(usageEvents)
      .where(and(eq(usageEvents.accountUserId, id), sql`${usageEvents.ts} <= now()`)).orderBy(desc(usageEvents.ts)).limit(1),
    db.select({ id: replaySessions.id, shortId: items.shortId, title: items.title, startedAt: replaySessions.startedAt })
      .from(replaySessions).innerJoin(items, eq(items.id, replaySessions.itemId))
      .where(and(theirs, gt(replaySessions.eventCount, 0))).orderBy(desc(replaySessions.startedAt)),
  ]);

  return {
    id: p.id, name: p.name, email: /\.invalid$/i.test(p.email) ? null : p.email, phone: p.phone, locale: p.locale,
    addedAt: p.createdAt.toISOString(),
    crumb,
    lastSeenAt: latest(p.lastSeenAt, event?.at),
    lastWroteAt: latest(sent[0]?.at, reply?.at),
    requests: sent.map(({ at: _, ...r }) => r),
    replays: replays.map(r => ({ ...r, startedAt: r.startedAt.toISOString() })),
  };
}
