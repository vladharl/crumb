import "server-only";
import { and, eq, isNotNull, isNull, lt, notInArray, sql } from "drizzle-orm";
import { db, items, queues } from "@crumb/db";
import { CLOSED_STATUSES } from "@crumb/ui";
import { reminderStage } from "@/lib/routing";
import { notifyReplyDue } from "@/lib/vendor-notify";
import { log } from "@/lib/log";

const BATCH = 500;

/**
 * Sends the first-reply reminders that are due: once at 80% of a queue's
 * target ("due soon") and once when it passes ("overdue"). Only open requests
 * in a queue with no public teammate reply yet. Run every 15 minutes.
 */
export async function sweepReplyTimers(opts: { dryRun?: boolean; now?: number } = {}): Promise<{ checked: number; reminded: number }> {
  const now = opts.now ?? Date.now();
  const rows = await db
    .select({
      id: items.id, workspaceId: items.workspaceId, createdAt: items.createdAt, dueAt: items.replyDueAt,
      reminded: items.replyReminded, assigneeId: items.assigneeId, queueName: queues.name, queueOwnerId: queues.ownerWorkspaceUserId,
    })
    .from(items)
    .innerJoin(queues, eq(queues.id, items.queueId))
    .where(and(
      isNotNull(items.replyDueAt),
      lt(items.replyReminded, 2),
      isNull(items.mergedIntoId),
      notInArray(items.status, [...CLOSED_STATUSES]),
      sql`${items.createdAt} + (${items.replyDueAt} - ${items.createdAt}) * 0.8 <= ${new Date(now).toISOString()}::timestamptz`,
      sql`not exists (select 1 from replies r where r.item_id = ${items.id} and r.workspace_user_id is not null and r.internal = false)`,
    ))
    .limit(BATCH);
  let reminded = 0;
  for (const r of rows) {
    const stage = reminderStage(r.createdAt, r.dueAt!, now);
    if (stage <= r.reminded) continue;
    if (!opts.dryRun) {
      try {
        await notifyReplyDue({
          workspaceId: r.workspaceId, itemId: r.id, stage: stage as 1 | 2, dueAt: r.dueAt!,
          queueName: r.queueName, assigneeId: r.assigneeId, queueOwnerId: r.queueOwnerId,
        });
      } catch (err) {
        log.error("reply timer notify failed", { scope: "crumb/reply-timers", itemId: r.id, err });
      }
      // Stamped either way, so a failing provider doesn't repeat it every run.
      await db.update(items).set({ replyReminded: stage }).where(eq(items.id, r.id));
    }
    reminded++;
  }
  return { checked: rows.length, reminded };
}
