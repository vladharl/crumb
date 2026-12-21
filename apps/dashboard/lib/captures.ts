import "server-only";
import { and, eq } from "drizzle-orm";
import { db, accounts, inboundCaptures, type Workspace } from "@crumb/db";
import { matchAccountConfigured, suggestAccount } from "@/lib/ai/match-account";
import { withAiBudget } from "@/lib/ai/run";
import { aiAllowedFor, redactFor, redactNullable } from "@/lib/privacy/policy";
import { isBlockedSender } from "@/lib/items/delete";
import { log } from "@/lib/log";
import { emitEvent } from "@/lib/webhooks";

export type CaptureSource =
  | "email"
  | "slack"
  | "extension"
  | "gong"
  | "zendesk"
  | "intercom"
  | "freshdesk"
  | "freshchat"
  | "pendo"
  | "qualtrics"
  | "github"
  | "discord"
  | "servicenow";

export type CaptureInput = {
  source: CaptureSource;
  fromEmail: string | null;
  fromName: string | null;
  subject: string | null;
  body: string;
  rawMeta?: unknown;
  // ── Autopilot extras (pulled connectors). Native callers omit these. ──
  externalId?: string | null; // provider record id — idempotency key
  duplicateOfItemId?: string | null;
  duplicateSimilarity?: number | null;
  relevanceScore?: number | null;
  // The gate may land a capture already decided (e.g. accepted+createdItemId for
  // an auto-promote audit row, or dismissed for an irrelevant-but-logged record).
  status?: "pending" | "accepted" | "dismissed";
  createdItemId?: string | null;
  // When the caller already ran the account suggester (the gate does), pass it
  // through to avoid a second metered AI call.
  suggestion?: { accountId: string | null; accountName: string | null; confidence: number } | null;
};

// Create a PENDING inbound capture, running the Cloud-only AI account suggester
// first (best-effort, metered) unless the caller already supplied one. Shared by
// the forwarded-email webhook, the extension API, and the feedback connectors.
// The capture is reviewed/confirmed in the Inbox (the retired /captures tile).
// Returns null when this provider record was already captured: the insert is a
// no-op on the unique (workspace, source, external_id) index, so two runs over
// the same record can't collide. Captures without an external_id never conflict.
// Also null, with nothing stored, when the sender's feedback was marked as spam
// (lib/items/delete), whichever route it came in by.
export async function createInboundCapture(ws: Workspace, rawInput: CaptureInput): Promise<string | null> {
  if (await isBlockedSender(ws.id, rawInput.fromEmail)) return null;
  // Redacted before the account suggester or the database sees it.
  const input = { ...rawInput, subject: redactNullable(ws, rawInput.subject), body: redactFor(ws, rawInput.body) };
  let suggestion = input.suggestion ?? null;
  if (suggestion === null && matchAccountConfigured() && aiAllowedFor(ws, input.source)) {
    // A provider retry of a record already captured would come back null from
    // the insert anyway: check first, so it doesn't spend an AI unit.
    if (input.externalId) {
      const [seen] = await db
        .select({ id: inboundCaptures.id })
        .from(inboundCaptures)
        .where(and(
          eq(inboundCaptures.workspaceId, ws.id),
          eq(inboundCaptures.source, input.source),
          eq(inboundCaptures.externalId, input.externalId),
        ))
        .limit(1);
      if (seen) return null;
    }
    try {
      const rows = await db
        .select({ id: accounts.id, name: accounts.name })
        .from(accounts)
        .where(eq(accounts.workspaceId, ws.id))
        .limit(200);
      const res = await withAiBudget(ws, () =>
        suggestAccount({ fromEmail: input.fromEmail, fromName: input.fromName, subject: input.subject, body: input.body }, rows),
      );
      if (res.ok) suggestion = res.value;
    } catch (err) {
      log.error("inbound account suggest failed", { scope: "crumb/inbound", err });
    }
  }

  const status = input.status ?? "pending";
  const [cap] = await db
    .insert(inboundCaptures)
    .values({
      workspaceId: ws.id,
      source: input.source,
      fromEmail: input.fromEmail,
      fromName: input.fromName,
      subject: input.subject,
      body: input.body,
      externalId: input.externalId ?? null,
      suggestedAccountId: suggestion?.accountId ?? null,
      suggestedAccountName: suggestion?.accountName ?? null,
      suggestedConfidence: suggestion?.confidence ?? null,
      duplicateOfItemId: input.duplicateOfItemId ?? null,
      duplicateSimilarity: input.duplicateSimilarity ?? null,
      relevanceScore: input.relevanceScore ?? null,
      status,
      createdItemId: input.createdItemId ?? null,
      rawMeta: input.rawMeta != null ? JSON.stringify(input.rawMeta) : null,
    })
    .onConflictDoNothing({ target: [inboundCaptures.workspaceId, inboundCaptures.source, inboundCaptures.externalId] })
    .returning({ id: inboundCaptures.id });
  if (!cap) return null;

  // A capture that lands already decided (Autopilot accepted or dismissed it)
  // never waits in the review queue, so it isn't announced as one.
  if (status === "pending") void emitEvent(ws.id, {
    type: "capture.created",
    workspace: ws.slug,
    capture: { id: cap.id, source: input.source, subject: input.subject, status },
    at: new Date().toISOString(),
  });
  return cap.id;
}
