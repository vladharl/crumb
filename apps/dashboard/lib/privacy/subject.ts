import "server-only";
import { rolePerms } from "@/lib/permissions";
import { createHash } from "node:crypto";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import {
  db, accountUsers, accounts, items, itemLogs, replies, attachments, inboundCaptures, replaySessions,
  usageEvents, publicFollows, replayChunks, roadmapFollows, customerNotifications, deletionLog,
  signals, signalOutcomes, pushDevices,
} from "@crumb/db";
import { deleteItems } from "@/lib/items/delete";
import { deleteBytes } from "@/lib/storage";
import { log } from "@/lib/log";

// Data subject requests (GDPR articles 15 and 17, CCPA): find, export and
// delete everything a workspace holds about one end user, by email. The
// widget's identity is the email (the JWT `sub`), so the email is the
// external id too. Used by Settings > Privacy and AI and by the API
// (app/api/v1/privacy/subject).
//
// What "everything" means here: the person's customer record (account_users),
// the requests they filed with their messages, files and recordings, their
// messages on other requests, forwarded emails and connector records from
// their address (inbound_captures), session replays, product usage events,
// public-page follows, roadmap follows, signals they wrote (an upload or API
// row whose author is their email; signals mirrored from their requests go
// with the requests) and churn or conversion records uploaded for them
// (signal_outcomes.person), and the phones they get notifications on
// (push_devices, which go with the person's record). Their account (the company) stays:
// it belongs to the workspace's customer, not to the person.
//
// Backups: a deleted row stays in the database backups until they roll off,
// CRUMB_BACKUP_RETENTION_DAYS after the deletion (see backupWindowDays).

export function normalizeSubject(email: string): string | null {
  const e = email.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 320 ? e : null;
}

export function subjectHash(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

export function backupWindowDays(): number | null {
  const n = Number(process.env.CRUMB_BACKUP_RETENTION_DAYS);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

export type SubjectSummary = {
  email: string;
  found: boolean;
  people: number;
  requests: number;
  messages: number;
  files: number;
  captures: number;
  replays: number;
  usageEvents: number;
  follows: number;
  signals: number;
  outcomes: number;
};

async function people(workspaceId: string, email: string) {
  return db
    .select({ id: accountUsers.id, name: accountUsers.name, email: accountUsers.email, accountName: accounts.name, createdAt: accountUsers.createdAt, lastSeenAt: accountUsers.lastSeenAt })
    .from(accountUsers)
    .innerJoin(accounts, eq(accounts.id, accountUsers.accountId))
    .where(and(eq(accountUsers.workspaceId, workspaceId), sql`lower(${accountUsers.email}) = ${email}`));
}

// Signals carry no person id: an upload or API row names its author, which
// is an email when the source knows one. Store reviews and social posts carry
// a nickname or handle, which an email never matches.
const bySignalAuthor = (workspaceId: string, email: string) =>
  and(eq(signals.workspaceId, workspaceId), sql`lower(${signals.author}) = ${email}`);
const byOutcomePerson = (workspaceId: string, email: string) =>
  and(eq(signalOutcomes.workspaceId, workspaceId), sql`lower(${signalOutcomes.person}) = ${email}`);

// Files they sent: their uploads, and those on their emails still waiting as captures.
const byFileSender = (workspaceId: string, email: string, ids: string[]) => or(
  inArray(attachments.uploadedByAccountUserId, ids),
  inArray(attachments.captureId, db.select({ id: inboundCaptures.id }).from(inboundCaptures)
    .where(and(eq(inboundCaptures.workspaceId, workspaceId), sql`lower(${inboundCaptures.fromEmail}) = ${email}`))),
);

async function count(q: Promise<Array<{ n: number }>>): Promise<number> {
  const [row] = await q;
  return Number(row?.n ?? 0);
}

export async function findSubject(workspaceId: string, email: string): Promise<SubjectSummary> {
  const who = await people(workspaceId, email);
  const ids = who.map(p => p.id);
  const none = ids.length === 0;
  const n = sql<number>`count(*)::int`;
  const [requests, messages, replays, events, roadmap] = none ? [0, 0, 0, 0, 0] : await Promise.all([
    count(db.select({ n }).from(items).where(and(eq(items.workspaceId, workspaceId), inArray(items.submitterId, ids)))),
    count(db.select({ n }).from(replies).where(inArray(replies.accountUserId, ids))),
    count(db.select({ n }).from(replaySessions).where(inArray(replaySessions.accountUserId, ids))),
    count(db.select({ n }).from(usageEvents).where(inArray(usageEvents.accountUserId, ids))),
    count(db.select({ n }).from(roadmapFollows).where(inArray(roadmapFollows.accountUserId, ids))),
  ]);
  const [files, captures, publicF, sigs, outs] = await Promise.all([
    count(db.select({ n }).from(attachments).where(byFileSender(workspaceId, email, ids))),
    count(db.select({ n }).from(inboundCaptures).where(and(eq(inboundCaptures.workspaceId, workspaceId), sql`lower(${inboundCaptures.fromEmail}) = ${email}`))),
    count(db.select({ n }).from(publicFollows).where(and(eq(publicFollows.workspaceId, workspaceId), sql`lower(${publicFollows.email}) = ${email}`))),
    count(db.select({ n }).from(signals).where(bySignalAuthor(workspaceId, email))),
    count(db.select({ n }).from(signalOutcomes).where(byOutcomePerson(workspaceId, email))),
  ]);
  const summary = {
    email, people: ids.length, requests, messages, files, captures, replays, usageEvents: events, follows: roadmap + publicF,
    signals: sigs, outcomes: outs,
  };
  return { ...summary, found: Object.entries(summary).some(([k, v]) => k !== "email" && (v as number) > 0) };
}

// Everything above as one JSON document, for the person's access request.
// Files and recordings are listed by name and size: the bytes stay in
// storage, and a teammate can download them from each request.
export async function exportSubject(workspaceId: string, email: string) {
  const who = await people(workspaceId, email);
  const ids = who.map(p => p.id);
  const none = ids.length === 0;
  const [reqs, msgs, files, replays, events, roadmap, captures, publicF, sigs, outs, phones] = await Promise.all([
    none ? [] : db.select({ id: items.shortId, title: items.title, body: items.body, type: items.type, status: items.status, source: items.source, context: items.context, pageLogs: itemLogs.lines, createdAt: items.createdAt, updatedAt: items.updatedAt })
      .from(items).leftJoin(itemLogs, eq(itemLogs.itemId, items.id)).where(and(eq(items.workspaceId, workspaceId), inArray(items.submitterId, ids))),
    none ? [] : db.select({ request: items.shortId, body: replies.body, createdAt: replies.createdAt })
      .from(replies).innerJoin(items, eq(items.id, replies.itemId)).where(and(inArray(replies.accountUserId, ids), eq(replies.internal, false))),
    db.select({ name: attachments.filename, bytes: attachments.sizeBytes, createdAt: attachments.createdAt })
      .from(attachments).where(byFileSender(workspaceId, email, ids)),
    none ? [] : db.select({ startedAt: replaySessions.startedAt })
      .from(replaySessions).where(inArray(replaySessions.accountUserId, ids)),
    none ? [] : db.select({ name: usageEvents.name, at: usageEvents.ts })
      .from(usageEvents).where(inArray(usageEvents.accountUserId, ids)).limit(10_000),
    none ? [] : db.select({ at: roadmapFollows.createdAt }).from(roadmapFollows).where(inArray(roadmapFollows.accountUserId, ids)),
    db.select({ source: inboundCaptures.source, subject: inboundCaptures.subject, body: inboundCaptures.body, createdAt: inboundCaptures.createdAt })
      .from(inboundCaptures).where(and(eq(inboundCaptures.workspaceId, workspaceId), sql`lower(${inboundCaptures.fromEmail}) = ${email}`)),
    db.select({ initiativeId: publicFollows.initiativeId, confirmedAt: publicFollows.confirmedAt, createdAt: publicFollows.createdAt })
      .from(publicFollows).where(and(eq(publicFollows.workspaceId, workspaceId), sql`lower(${publicFollows.email}) = ${email}`)),
    db.select({ kind: signals.kind, title: signals.title, body: signals.body, rating: signals.rating, url: signals.url, occurredAt: signals.occurredAt })
      .from(signals).where(bySignalAuthor(workspaceId, email)).limit(10_000),
    db.select({ outcome: signalOutcomes.outcome, occurredAt: signalOutcomes.occurredAt, valueCents: signalOutcomes.valueCents })
      .from(signalOutcomes).where(byOutcomePerson(workspaceId, email)),
    none ? [] : db.select({ platform: pushDevices.platform, createdAt: pushDevices.createdAt, lastSeenAt: pushDevices.seenAt })
      .from(pushDevices).where(inArray(pushDevices.accountUserId, ids)),
  ]);
  return {
    subject: email,
    exportedAt: new Date().toISOString(),
    profiles: who.map(p => ({ name: p.name, email: p.email, account: p.accountName, createdAt: p.createdAt, lastSeenAt: p.lastSeenAt })),
    requests: reqs,
    messages: msgs,
    files,
    sessionReplays: replays,
    usageEvents: events,
    phones,
    roadmapFollows: roadmap,
    publicFollows: publicF,
    forwardedAndConnectorRecords: captures,
    signals: sigs,
    outcomes: outs,
  };
}

export type SubjectDeleteResult = { counts: Record<string, number>; backupWindowDays: number | null };

// Erase the person. Their requests go through deleteItems (files, recordings
// and merges handled there); then their remaining rows; then the person.
// Logged in deletion_log by a hash of the email, never the email itself.
export async function deleteSubject(
  workspaceId: string,
  email: string,
  by: { workspaceUserId?: string | null; apiKeyId?: string | null },
): Promise<SubjectDeleteResult> {
  const who = await people(workspaceId, email);
  const ids = who.map(p => p.id);
  const counts: Record<string, number> = {};

  if (ids.length) {
    const theirs = await db.select({ shortId: items.shortId }).from(items)
      .where(and(eq(items.workspaceId, workspaceId), inArray(items.submitterId, ids)));
    let deleted = 0;
    for (let i = 0; i < theirs.length; i += 50) {
      const r = await deleteItems(
        { workspaceId, actorWorkspaceUserId: by.workspaceUserId ?? null, role: "admin", perms: rolePerms("admin") },
        { shortIds: theirs.slice(i, i + 50).map(t => t.shortId), mode: "delete" },
      );
      if (r.ok) deleted += r.deleted;
    }
    counts.requests = deleted;
    // Bytes of what's left of theirs (files on others' requests, recordings
    // not tied to their requests), gathered before the rows go.
    const keys = [
      ...(await db.select({ key: attachments.storageKey }).from(attachments).where(inArray(attachments.uploadedByAccountUserId, ids))),
      ...(await db.select({ key: replayChunks.storageKey }).from(replayChunks)
        .innerJoin(replaySessions, eq(replaySessions.id, replayChunks.sessionId))
        .where(inArray(replaySessions.accountUserId, ids))),
    ].map(r => r.key);
    counts.messages = (await db.delete(replies).where(inArray(replies.accountUserId, ids)).returning({ id: replies.id })).length;
    counts.files = (await db.delete(attachments).where(inArray(attachments.uploadedByAccountUserId, ids)).returning({ id: attachments.id })).length;
    counts.replays = (await db.delete(replaySessions).where(inArray(replaySessions.accountUserId, ids)).returning({ id: replaySessions.id })).length;
    counts.usageEvents = (await db.delete(usageEvents).where(inArray(usageEvents.accountUserId, ids)).returning({ id: usageEvents.id })).length;
    await db.delete(customerNotifications).where(inArray(customerNotifications.accountUserId, ids));
    let failed = 0;
    for (const key of keys) await deleteBytes(key).catch(() => { failed++; });
    if (failed) log.warn("subject delete left files in storage", { scope: "crumb/privacy", workspaceId, failed });
    counts.people = (await db.delete(accountUsers).where(inArray(accountUsers.id, ids)).returning({ id: accountUsers.id })).length;
  }
  const waiting = await db.delete(attachments).where(byFileSender(workspaceId, email, [])).returning({ key: attachments.storageKey });
  for (const f of waiting) await deleteBytes(f.key).catch(() => log.warn("subject delete left a file in storage", { scope: "crumb/privacy", workspaceId }));
  if (waiting.length) counts.files = (counts.files ?? 0) + waiting.length;
  counts.captures = (await db.delete(inboundCaptures)
    .where(and(eq(inboundCaptures.workspaceId, workspaceId), sql`lower(${inboundCaptures.fromEmail}) = ${email}`))
    .returning({ id: inboundCaptures.id })).length;
  counts.follows = (await db.delete(publicFollows)
    .where(and(eq(publicFollows.workspaceId, workspaceId), sql`lower(${publicFollows.email}) = ${email}`))
    .returning({ id: publicFollows.id })).length;
  // Their topic reviews go with each signal (signal_reviews cascades).
  counts.signals = (await db.delete(signals).where(bySignalAuthor(workspaceId, email))
    .returning({ id: signals.id })).length;
  counts.outcomes = (await db.delete(signalOutcomes).where(byOutcomePerson(workspaceId, email))
    .returning({ id: signalOutcomes.id })).length;

  await db.insert(deletionLog).values({
    workspaceId,
    reason: "subject_request",
    subjectHash: subjectHash(email),
    counts,
    byWorkspaceUserId: by.workspaceUserId ?? null,
    byApiKeyId: by.apiKeyId ?? null,
  });
  log.info("subject deleted", { scope: "crumb/privacy", workspaceId, counts });
  return { counts, backupWindowDays: backupWindowDays() };
}
