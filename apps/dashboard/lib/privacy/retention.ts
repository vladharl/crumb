import "server-only";
import { rolePerms } from "@/lib/permissions";
import { and, eq, inArray, lt, sql, type SQL } from "drizzle-orm";
import { db, attachments, inboundCaptures, itemLogs, items, replaySessions, replayChunks, retentionRules, deletionLog, type RetentionRule } from "@crumb/db";
import { deleteItems } from "@/lib/items/delete";
import { deleteBytes } from "@/lib/storage";
import { log } from "@/lib/log";

// Per-workspace retention rules (Settings > Privacy and AI), run by the
// hourly sweep (app/api/v1/internal/replay-sweep). Each rule deletes records
// of its kind older than its days, at most `limit` a run, and writes a
// deletion_log row with the counts. A rule for one source wins over the
// workspace's "*" rule of the same kind.
//   feedback: requests by last activity (updated_at), through deleteItems so
//             their messages, files and recordings go too
//   captures: inbound captures by arrival. ponytail: an accepted capture is
//             also Autopilot's "already ingested" marker, so a connector that
//             re-lists a record older than the rule can bring it back as new.
//   replays:  session replays by start, with their recorded bytes
//   logs:     the page logs that came with a request; the request stays

export const RETENTION_KINDS = ["feedback", "captures", "replays", "logs"] as const;
export type RetentionKind = (typeof RETENTION_KINDS)[number];
export const MIN_RETENTION_DAYS = 7;
export const MAX_RETENTION_DAYS = 3650;

const DEFAULT_LIMIT = 500;

// items.source as a rule's source key: the widget, the dashboard and the API
// leave it null (or "widget"), which rules call "native".
const ITEM_SOURCE_KEY = sql`coalesce(nullif(${items.source}, 'widget'), 'native')`;

function cutoff(days: number): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

// The source filter for a rule: its own source, or for "*" every source that
// has no rule of its own in this workspace.
function sourceFilter(rule: Pick<RetentionRule, "source">, others: string[], col: SQL) {
  if (rule.source !== "*") return sql`${col} = ${rule.source}`;
  if (others.length === 0) return sql`true`;
  return sql`${col} not in (${sql.join(others.map(o => sql`${o}`), sql`, `)})`;
}

/** What a rule deletes now: the rows of its kind that are past its days. */
function due(rule: Pick<RetentionRule, "workspaceId" | "kind" | "source" | "days">, siblings: Pick<RetentionRule, "kind" | "source">[]): SQL {
  const others = siblings.filter(s => s.kind === rule.kind && s.source !== "*").map(s => s.source), before = cutoff(rule.days);
  // Built with lt() so the cutoff goes out typed: postgres.js throws on a Date inside a raw sql template.
  switch (rule.kind) {
    case "feedback": return and(eq(items.workspaceId, rule.workspaceId), lt(items.updatedAt, before), sourceFilter(rule, others, ITEM_SOURCE_KEY))!;
    case "captures": return and(eq(inboundCaptures.workspaceId, rule.workspaceId), lt(inboundCaptures.createdAt, before), sourceFilter(rule, others, sql`${inboundCaptures.source}`))!;
    case "replays": return and(eq(replaySessions.workspaceId, rule.workspaceId), lt(replaySessions.startedAt, before))!;
    case "logs": return and(eq(items.workspaceId, rule.workspaceId), lt(itemLogs.createdAt, before))!;
    default: return sql`false`;
  }
}

/** How many records a rule would delete if it ran now. */
export async function countDue(rule: Pick<RetentionRule, "workspaceId" | "kind" | "source" | "days">): Promise<number> {
  const siblings = await db.select().from(retentionRules).where(eq(retentionRules.workspaceId, rule.workspaceId));
  const n = { n: sql<number>`count(*)::int` }, where = due(rule, siblings);
  const [row] = rule.kind === "feedback" ? await db.select(n).from(items).where(where)
    : rule.kind === "captures" ? await db.select(n).from(inboundCaptures).where(where)
      : rule.kind === "replays" ? await db.select(n).from(replaySessions).where(where)
        : await db.select(n).from(itemLogs).innerJoin(items, eq(items.id, itemLogs.itemId)).where(where);
  return row?.n ?? 0;
}

async function runRule(rule: RetentionRule, siblings: RetentionRule[], limit: number): Promise<number> {
  const past = due(rule, siblings);

  if (rule.kind === "feedback") {
    const doomed = await db.select({ shortId: items.shortId }).from(items)
      .where(past)
      .limit(limit);
    let n = 0;
    for (let i = 0; i < doomed.length; i += 50) {
      const r = await deleteItems(
        { workspaceId: rule.workspaceId, actorWorkspaceUserId: null, role: "admin", perms: rolePerms("admin") },
        { shortIds: doomed.slice(i, i + 50).map(d => d.shortId), mode: "delete" },
      );
      if (r.ok) n += r.deleted;
    }
    return n;
  }

  if (rule.kind === "captures") {
    const doomed = await db.select({ id: inboundCaptures.id }).from(inboundCaptures)
      .where(past)
      .limit(limit);
    if (doomed.length === 0) return 0;
    const ids = doomed.map(d => d.id);
    const keys = await db.select({ key: attachments.storageKey }).from(attachments).where(inArray(attachments.captureId, ids));
    const rows = await db.delete(inboundCaptures).where(inArray(inboundCaptures.id, ids)).returning({ id: inboundCaptures.id });
    for (const k of keys) await deleteBytes(k.key).catch(() => undefined);
    return rows.length;
  }

  if (rule.kind === "replays") {
    const doomed = await db.select({ id: replaySessions.id }).from(replaySessions)
      .where(past)
      .limit(limit);
    if (doomed.length === 0) return 0;
    const ids = doomed.map(d => d.id);
    const keys = await db.select({ key: replayChunks.storageKey }).from(replayChunks).where(inArray(replayChunks.sessionId, ids));
    await db.delete(replaySessions).where(inArray(replaySessions.id, ids));
    for (const k of keys) await deleteBytes(k.key).catch(() => undefined);
    return ids.length;
  }

  if (rule.kind === "logs") {
    const doomed = db.select({ id: itemLogs.itemId }).from(itemLogs)
      .innerJoin(items, eq(items.id, itemLogs.itemId))
      .where(past)
      .limit(limit);
    const rows = await db.delete(itemLogs).where(inArray(itemLogs.itemId, doomed)).returning({ id: itemLogs.itemId });
    return rows.length;
  }
  return 0;
}

export async function sweepRetention(opts: { limit?: number } = {}): Promise<{ rules: number; deleted: number }> {
  const limit = opts.limit && opts.limit > 0 ? opts.limit : DEFAULT_LIMIT;
  const rules = await db.select().from(retentionRules);
  let deleted = 0;
  for (const rule of rules) {
    try {
      const n = await runRule(rule, rules.filter(r => r.workspaceId === rule.workspaceId), limit);
      if (n > 0) {
        deleted += n;
        await db.insert(deletionLog).values({ workspaceId: rule.workspaceId, reason: "retention", ruleId: rule.id, counts: { [rule.kind]: n } });
      }
    } catch (err) {
      log.error("retention rule failed", { scope: "crumb/privacy", ruleId: rule.id, err });
    }
  }
  return { rules: rules.length, deleted };
}
