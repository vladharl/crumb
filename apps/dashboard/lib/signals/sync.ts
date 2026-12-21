import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db, signalSources, type SignalSource } from "@crumb/db";
import { openNullable } from "@/lib/crypto-at-rest";
import { log } from "@/lib/log";
import { FeedbackSyncError, type SyncFailure } from "@/lib/integrations/feedback/types";
import { appstore, testflight } from "./apple";
import { googleplay } from "./google-play";
import { discourse, reddit, x } from "./social";
import type { SignalAdapter } from "./types";
import { upsertSignals } from "./store";

// Pulls one signal source: claim it (a second run gets nothing), read what's
// new since the cursor, write it, move the cursor. auth and config failures
// wait for an admin; transient ones retry with backoff (15 min doubling, 6 h
// cap), the same rules as the feedback connectors.

const ADAPTERS: Partial<Record<string, SignalAdapter>> = { appstore, testflight, googleplay, reddit, x, discourse };

export function registerAdapter(a: SignalAdapter) { ADAPTERS[a.kind] = a; }
export function adapterFor(kind: string): SignalAdapter | undefined { return ADAPTERS[kind]; }

const BACKOFF_BASE_MS = 15 * 60_000;
const BACKOFF_CAP_MS = 6 * 60 * 60_000;
const MAX_FAILURES = 5;
// Google Play only keeps a week; anything else every 30 minutes is plenty.
const EVERY_MS = 30 * 60_000;

export function sourceDue(s: Pick<SignalSource, "status" | "error" | "failures" | "updatedAt" | "lastSyncedAt">, now = Date.now()): boolean {
  if (s.status === "paused") return false;
  if (s.status === "error" && s.error !== "transient") return false;
  if (s.failures > 0) return now >= s.updatedAt.getTime() + Math.min(BACKOFF_BASE_MS * 2 ** (s.failures - 1), BACKOFF_CAP_MS);
  return !s.lastSyncedAt || now - s.lastSyncedAt.getTime() >= EVERY_MS;
}

export type SourceSyncResult = { ok: true; written: number; more: boolean } | { ok: false; error: SyncFailure | "sync_running" | "unknown_kind" };

export async function syncSignalSource(sourceId: string): Promise<SourceSyncResult> {
  const [src] = await db.update(signalSources).set({ syncingSince: new Date() })
    .where(and(eq(signalSources.id, sourceId),
      sql`(${signalSources.syncingSince} is null or ${signalSources.syncingSince} < now() - interval '30 minutes')`))
    .returning();
  if (!src) return { ok: false, error: "sync_running" };
  const adapter = adapterFor(src.kind);
  if (!adapter) {
    await db.update(signalSources).set({ syncingSince: null }).where(eq(signalSources.id, src.id));
    return { ok: false, error: "unknown_kind" };
  }
  try {
    const page = await adapter.listSince({ kind: src.kind as never, config: src.config, secret: openNullable(src.secret), cursor: src.cursor });
    const written = await upsertSignals(src.workspaceId, src.kind, src.id, page.records);
    await db.update(signalSources).set({
      cursor: page.nextCursor ?? src.cursor, lastSyncedAt: new Date(), status: "active", error: null,
      failures: 0, syncingSince: null, updatedAt: new Date(),
    }).where(eq(signalSources.id, src.id));
    log.info("signal source synced", { scope: `crumb/signals/${src.kind}`, workspaceId: src.workspaceId, written, more: !page.done });
    return { ok: true, written, more: !page.done };
  } catch (err) {
    const reason: SyncFailure = err instanceof FeedbackSyncError ? err.reason : "transient";
    const failures = src.failures + 1;
    const status = reason === "transient" && failures < MAX_FAILURES ? "active" : "error";
    log.error("signal source sync failed", { scope: `crumb/signals/${src.kind}`, workspaceId: src.workspaceId, reason, failures, err: String(err) });
    await db.update(signalSources).set({ status, error: reason, failures, syncingSince: null, updatedAt: new Date() })
      .where(eq(signalSources.id, src.id));
    return { ok: false, error: reason };
  }
}
