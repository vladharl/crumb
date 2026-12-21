import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, signals, type ItemContext } from "@crumb/db";
import { privacyFields, redactFor } from "@/lib/privacy/policy";

// A one-tap reaction is a signal (kind "reaction"): it shows in Signals next
// to store reviews and uploads, by screen (title), with the customer's account.
// The customer said how they feel, so the sentiment is theirs (+1 / -1) and
// the AI never rewrites it. A bare tap has no words to read, so it skips the
// AI steps; a reaction with a comment is read like any other signal.

export type ReactionInput = {
  workspaceId: string;
  accountId: string;
  accountUserId: string;
  author: string | null;
  target: string;
  reaction: "up" | "down";
  comment?: string;
  clientRef?: string;
  context?: ItemContext;
};

const PLATFORMS = new Set(["ios", "android", "web"]);

export async function recordReaction(r: ReactionInput): Promise<{ id: string; duplicate: boolean }> {
  const privacy = await privacyFields(r.workspaceId);
  const comment = r.comment ? redactFor(privacy, r.comment) : "";
  // Same customer + same client_ref = the same tap, resent from the queue.
  const externalId = `${r.accountUserId}:${r.clientRef ?? randomUUID()}`;
  const c = r.context ?? {};
  const at = c.written_at && Date.parse(c.written_at) <= Date.now() ? new Date(c.written_at) : new Date();
  const now = new Date();
  const [row] = await db
    .insert(signals)
    .values({
      workspaceId: r.workspaceId,
      kind: "reaction",
      externalId,
      channel: c.channel === "beta" ? "beta" : "production",
      title: r.target,
      body: comment || (r.reaction === "up" ? "Thumbs up" : "Thumbs down"),
      lang: c.locale ? c.locale.split("-")[0]!.toLowerCase().slice(0, 8) : null,
      author: r.author,
      occurredAt: at,
      platform: c.platform && PLATFORMS.has(c.platform) ? c.platform : "other",
      appVersion: c.app_version?.slice(0, 40) ?? null,
      osVersion: c.os?.slice(0, 40) ?? null,
      device: c.device?.slice(0, 80) ?? null,
      accountId: r.accountId,
      meta: { reaction: r.reaction, target: r.target, account_user_id: r.accountUserId },
      sentiment: r.reaction === "up" ? 1 : -1,
      sentimentSource: "human",
      ...(comment ? {} : { embeddedAt: now, readAt: now }),
    })
    .onConflictDoNothing()
    .returning({ id: signals.id });
  if (row) return { id: row.id, duplicate: false };
  const [prev] = await db
    .select({ id: signals.id })
    .from(signals)
    .where(and(eq(signals.workspaceId, r.workspaceId), eq(signals.kind, "reaction"), eq(signals.externalId, externalId)))
    .limit(1);
  return { id: prev!.id, duplicate: true };
}
