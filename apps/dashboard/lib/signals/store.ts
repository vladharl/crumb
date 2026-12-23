import "server-only";
import { sql } from "drizzle-orm";
import { db, signals, type NewSignal } from "@crumb/db";
import { normalizeRecord, type SignalRecord } from "./types";
import { privacyFields, redactFor, redactNullable } from "@/lib/privacy/policy";

const CHUNK = 500;

// Writes records as signals, many rows per statement. A record seen before
// (same workspace, kind and external id) is updated in place: a re-pulled
// review that was edited keeps one row. A version learned later is kept, a
// version missing later is not erased. Returns how many rows were written.
export async function upsertSignals(
  workspaceId: string,
  kind: string,
  sourceId: string | null,
  records: SignalRecord[],
): Promise<number> {
  const rows: NewSignal[] = [];
  const seen = new Set<string>();
  // The workspace's redaction (Settings > Privacy and AI) applies before a
  // signal is stored, as it does for requests.
  const privacy = await privacyFields(workspaceId);
  for (const raw of records) {
    const r = normalizeRecord(raw);
    if (!r || seen.has(r.externalId)) continue;
    seen.add(r.externalId);
    rows.push({
      workspaceId, kind, sourceId, externalId: r.externalId, channel: r.channel ?? "production",
      title: redactNullable(privacy, r.title ?? null), body: redactFor(privacy, r.body), lang: r.lang ?? null, rating: r.rating ?? null, author: r.author ?? null,
      url: r.url ?? null, occurredAt: r.occurredAt, platform: r.platform ?? null, appVersion: r.appVersion ?? null,
      osVersion: r.osVersion ?? null, device: r.device ?? null, country: r.country ?? null, accountId: r.accountId ?? null, meta: r.meta ?? {},
    });
  }
  let n = 0;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const part = rows.slice(i, i + CHUNK);
    const res = await db.insert(signals).values(part).onConflictDoUpdate({
      target: [signals.workspaceId, signals.kind, signals.externalId],
      set: {
        title: sql`excluded.title`,
        body: sql`excluded.body`,
        rating: sql`excluded.rating`,
        channel: sql`excluded.channel`,
        occurredAt: sql`excluded.occurred_at`,
        lang: sql`coalesce(excluded.lang, ${signals.lang})`,
        appVersion: sql`coalesce(excluded.app_version, ${signals.appVersion})`,
        osVersion: sql`coalesce(excluded.os_version, ${signals.osVersion})`,
        device: sql`coalesce(excluded.device, ${signals.device})`,
        country: sql`coalesce(excluded.country, ${signals.country})`,
        platform: sql`coalesce(excluded.platform, ${signals.platform})`,
        accountId: sql`coalesce(excluded.account_id, ${signals.accountId})`,
        meta: sql`${signals.meta} || excluded.meta`,
      },
    }).returning({ id: signals.id });
    n += res.length;
  }
  return n;
}

// Requests made since `since` become signals too (SQL fn, migration 0067).
// One statement covers every workspace, so a workspace, account or request
// deleted while it runs fails the whole copy on its foreign key (23503). The
// next try no longer sees the deleted rows.
export async function mirrorItems(since: Date): Promise<number> {
  for (let attempt = 1; ; attempt++) {
    try {
      const [r] = await db.execute<{ n: number }>(sql`SELECT crumb_mirror_items(${since.toISOString()}::timestamptz) AS n`);
      return Number(r?.n ?? 0);
    } catch (err) {
      const e = err as { code?: string; cause?: { code?: string } };
      if ((e.code ?? e.cause?.code) !== "23503" || attempt >= 5) throw err;
    }
  }
}

// Account names in an upload, matched case-insensitively to this workspace's
// accounts. An unknown name is left unlinked, not created.
export async function accountIdsByName(workspaceId: string, names: string[]): Promise<Map<string, string>> {
  const want = [...new Set(names.map(n => n.trim().toLowerCase()).filter(Boolean))];
  if (!want.length) return new Map();
  const rows = await db.execute<{ id: string; k: string }>(sql`
    SELECT id, lower(name) AS k FROM accounts
    WHERE workspace_id = ${workspaceId} AND lower(name) IN (${sql.join(want.map(w => sql`${w}`), sql`, `)})`);
  return new Map(rows.map(r => [r.k, r.id]));
}
