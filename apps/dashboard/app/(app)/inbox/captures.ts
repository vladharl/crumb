import "server-only";
import { asc, desc, and, eq, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { accounts, attachments, db, inboundCaptures } from "@crumb/db";
import type { AccountOption, CaptureRow } from "./CaptureTriage";

// Pending captures (forwarded feedback awaiting account mapping) surfaced at the
// top of the Inbox. Lifted from the retired Captures page's tile query.
export async function loadPendingCaptures(workspaceId: string): Promise<{ captures: CaptureRow[]; accountOptions: AccountOption[] }> {
  const sug = alias(accounts, "sug_acct");
  const rows = await db
    .select({
      id: inboundCaptures.id,
      source: inboundCaptures.source,
      fromEmail: inboundCaptures.fromEmail,
      fromName: inboundCaptures.fromName,
      subject: inboundCaptures.subject,
      body: inboundCaptures.body,
      suggestedAccountId: inboundCaptures.suggestedAccountId,
      suggestedAccountName: inboundCaptures.suggestedAccountName,
      suggestedConfidence: inboundCaptures.suggestedConfidence,
      createdAt: inboundCaptures.createdAt,
      sugName: sug.name,
    })
    .from(inboundCaptures)
    .leftJoin(sug, eq(sug.id, inboundCaptures.suggestedAccountId))
    .where(and(eq(inboundCaptures.workspaceId, workspaceId), eq(inboundCaptures.status, "pending")))
    .orderBy(desc(inboundCaptures.createdAt));

  const accountOptions: AccountOption[] = await db
    .select({ id: accounts.id, name: accounts.name })
    .from(accounts)
    .where(eq(accounts.workspaceId, workspaceId))
    .orderBy(asc(accounts.name));

  const files = rows.length === 0 ? [] : await db
    .select({ id: attachments.id, filename: attachments.filename, captureId: attachments.captureId })
    .from(attachments)
    .where(inArray(attachments.captureId, rows.map(r => r.id)))
    .orderBy(asc(attachments.createdAt));

  const captures: CaptureRow[] = rows.map(r => ({
    id: r.id,
    source: r.source,
    fromEmail: r.fromEmail,
    fromName: r.fromName,
    subject: r.subject,
    body: r.body,
    files: files.filter(f => f.captureId === r.id).map(f => ({ id: f.id, filename: f.filename })),
    suggestedAccountId: r.suggestedAccountId,
    suggestedAccountName: r.sugName ?? r.suggestedAccountName,
    suggestedConfidence: r.suggestedConfidence,
    createdAtIso: r.createdAt.toISOString(),
  }));

  return { captures, accountOptions };
}
