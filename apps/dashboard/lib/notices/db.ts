import "server-only";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import {
  db, accounts, accountUsers, items, notices, noticeRecipients, workspaces, workspaceUsers,
  type Notice, type NoticeConfig, type Workspace,
} from "@crumb/db";
import { buildThreadUrl, emailConfigured, sendStatusChangeNotification } from "@/lib/email";
import { pickCustomerLang, type CustomerLang } from "@/lib/email/customer-i18n";
import { emailStatus, loadItemsByIds } from "@/lib/items/mutations";
import { originFromHeaders } from "@/lib/origin";
import { log } from "@/lib/log";
import {
  budget, channelsReady, perMinute, skipReason,
  type HandoffNotice, type HandoffPerson, type NoticeAudience, type NoticeChannel, type SkipReason,
} from "./core";
import { brazeHandoff, sfmcHandoff } from "./handoff";

// Who a notice reaches, made once when the notice is made:
//   requesters: whoever asked for the request, and whoever asked for one
//     merged into it that still follows it (reads Duplicate), once each, about
//     their own request.
//   accounts: also everyone else at those requesters' accounts and at the
//     locations under them, told about the notice's request.
type Person = {
  id: string;
  ownItemId: string | null;
  ownSource: string | null | undefined;
  email: string;
  name: string;
  accountName: string;
  lang: CustomerLang;
  unsubscribedAll: boolean;
  notifyStatus: boolean;
  blocked: boolean;
  emailOthers: boolean;
};

async function loadPeople(workspaceId: string, itemId: string, audience: NoticeAudience): Promise<Person[]> {
  const asked = await db.execute<{
    id: string; own: string; source: string | null; bl: string | null; dl: string | null;
    email: string; name: string; locale: string | null; unsub: boolean; ns: boolean; blocked: boolean; account: string; account_id: string; others: boolean;
  }>(sql`
    SELECT DISTINCT ON (u.id)
      u.id, i.id AS own, i.source, i.context->>'locale' AS bl, i.detected_lang AS dl,
      u.email, u.name, u.locale, u.unsubscribed_all AS unsub, u.notify_status AS ns,
      (u.blocked_at IS NOT NULL) AS blocked, a.name AS account, a.id AS account_id, w.email_other_sources AS others
    FROM items i
    JOIN account_users u ON u.id = i.submitter_id
    JOIN accounts a ON a.id = u.account_id
    JOIN workspaces w ON w.id = i.workspace_id
    WHERE i.workspace_id = ${workspaceId}
      AND (i.id = ${itemId} OR (i.merged_into_id = ${itemId} AND i.status = 'duplicate'))
    ORDER BY u.id, (i.id = ${itemId}) DESC, i.created_at`);
  const people: Person[] = asked.map(r => ({
    id: r.id, ownItemId: r.own, ownSource: r.source, email: r.email, name: r.name, accountName: r.account,
    lang: pickCustomerLang(r.locale, r.bl, r.dl),
    unsubscribedAll: r.unsub, notifyStatus: r.ns, blocked: r.blocked, emailOthers: r.others,
  }));
  if (audience !== "accounts" || !asked.length) return people;

  const accountIds: string[] = [...new Set(asked.map(r => r.account_id))];
  const seen = new Set(people.map(p => p.id));
  const more = await db
    .select({
      id: accountUsers.id, email: accountUsers.email, name: accountUsers.name, locale: accountUsers.locale,
      unsub: accountUsers.unsubscribedAll, ns: accountUsers.notifyStatus, blockedAt: accountUsers.blockedAt, account: accounts.name,
    })
    .from(accountUsers)
    .innerJoin(accounts, eq(accounts.id, accountUsers.accountId))
    .where(and(
      eq(accountUsers.workspaceId, workspaceId),
      or(inArray(accounts.id, accountIds), inArray(accounts.parentAccountId, accountIds)),
    ));
  for (const m of more) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    people.push({
      id: m.id, ownItemId: null, ownSource: undefined, email: m.email, name: m.name, accountName: m.account,
      lang: pickCustomerLang(m.locale), unsubscribedAll: m.unsub, notifyStatus: m.ns, blocked: !!m.blockedAt, emailOthers: false,
    });
  }
  return people;
}

export type NoticePreview = {
  total: number;
  willSend: number;
  asked: number;
  skipped: Partial<Record<SkipReason, number>>;
  langs: Partial<Record<CustomerLang, number>>;
};

function judge(people: Person[], channel: NoticeChannel) {
  return people.map(p => ({ p, skip: skipReason({ channel, email: p.email, ownSource: p.ownSource, unsubscribedAll: p.unsubscribedAll, notifyStatus: p.notifyStatus, blocked: p.blocked, emailOthers: p.emailOthers }) }));
}

export async function previewNotice(workspaceId: string, itemId: string, audience: NoticeAudience, channel: NoticeChannel): Promise<NoticePreview> {
  const judged = judge(await loadPeople(workspaceId, itemId, audience), channel);
  const out: NoticePreview = { total: judged.length, willSend: 0, asked: 0, skipped: {}, langs: {} };
  for (const { p, skip } of judged) {
    if (p.ownItemId) out.asked++;
    if (skip) out.skipped[skip] = (out.skipped[skip] ?? 0) + 1;
    else {
      out.willSend++;
      out.langs[p.lang] = (out.langs[p.lang] ?? 0) + 1;
    }
  }
  return out;
}

// Makes the notice and writes every recipient. People in `exclude` (already
// told by the status change itself) are written as skipped, so the counts add up.
export async function createNotice(input: {
  workspace: Pick<Workspace, "id" | "notices">;
  itemId: string;
  toStatus: string;
  message: string | null;
  audience: NoticeAudience;
  channel: NoticeChannel;
  createdBy: string | null;
  exclude?: ReadonlySet<string>;
}): Promise<{ ok: true; notice: Notice } | { ok: false; error: string }> {
  if (!channelsReady(input.workspace.notices).includes(input.channel)) return { ok: false, error: "channel_not_set_up" };
  const judged = judge(await loadPeople(input.workspace.id, input.itemId, input.audience), input.channel);
  if (!judged.length) return { ok: false, error: "nobody_to_tell" };
  const rows = judged.map(({ p, skip }) => {
    const told = input.exclude?.has(p.id);
    return {
      accountUserId: p.id, ownItemId: p.ownItemId, lang: p.lang,
      state: told || skip ? "skipped" : "pending",
      note: told ? "already_told" : skip,
    };
  });
  const skipped = rows.filter(r => r.state === "skipped").length;
  const notice = await db.transaction(async (tx) => {
    const [n] = await tx.insert(notices).values({
      workspaceId: input.workspace.id, itemId: input.itemId, toStatus: input.toStatus, message: input.message,
      audience: input.audience, channel: input.channel, createdBy: input.createdBy,
      total: rows.length, skipped, state: skipped === rows.length ? "done" : "queued",
      finishedAt: skipped === rows.length ? new Date() : null,
    }).returning();
    for (let i = 0; i < rows.length; i += 5000) {
      await tx.insert(noticeRecipients).values(rows.slice(i, i + 5000).map(r => ({ ...r, noticeId: n.id })));
    }
    return n;
  });
  log.info("notice queued", { scope: "crumb/notices", workspaceId: input.workspace.id, noticeId: notice.id, total: rows.length, skipped });
  return { ok: true, notice };
}

export async function listNotices(workspaceId: string, limit = 50) {
  return db
    .select({
      id: notices.id, toStatus: notices.toStatus, audience: notices.audience, channel: notices.channel, state: notices.state,
      total: notices.total, sent: notices.sent, skipped: notices.skipped, failed: notices.failed, lastError: notices.lastError,
      createdAt: notices.createdAt, finishedAt: notices.finishedAt, message: notices.message,
      shortId: items.shortId, title: items.title, by: workspaceUsers.name,
    })
    .from(notices)
    .innerJoin(items, eq(items.id, notices.itemId))
    .leftJoin(workspaceUsers, eq(workspaceUsers.id, notices.createdBy))
    .where(eq(notices.workspaceId, workspaceId))
    .orderBy(desc(notices.createdAt))
    .limit(limit);
}

export async function cancelNotice(workspaceId: string, id: string): Promise<boolean> {
  const r = await db.update(notices).set({ state: "cancelled", finishedAt: new Date() })
    .where(and(eq(notices.id, id), eq(notices.workspaceId, workspaceId), inArray(notices.state, ["queued", "sending"])))
    .returning({ id: notices.id });
  return r.length > 0;
}

// ─── sending (the notices cron) ─────────────────────────────

const RUN_CAP = 2000;          // most recipients one run takes on, all workspaces
const STALE_MS = 10 * 60_000;  // a claim older than this was a crashed run
const EMAIL_CONCURRENCY = 8;

type Claimed = { accountUserId: string; ownItemId: string | null; lang: string };

// The pick runs once, in a materialized CTE: as an IN (... LIMIT n) subquery
// Postgres can run it again per row and claim more than n.
async function claim(noticeId: string, n: number, now: Date): Promise<Claimed[]> {
  const stale = new Date(now.getTime() - STALE_MS);
  const r = await db.execute<{ account_user_id: string; own_item_id: string | null; lang: string }>(sql`
    WITH picked AS MATERIALIZED (
      SELECT notice_id, account_user_id FROM notice_recipients
      WHERE notice_id = ${noticeId}
        AND (state = 'pending' OR (state = 'working' AND done_at < ${stale.toISOString()}::timestamptz))
      LIMIT ${n} FOR UPDATE SKIP LOCKED)
    UPDATE notice_recipients r SET state = 'working', done_at = ${now.toISOString()}::timestamptz
    FROM picked p
    WHERE r.notice_id = p.notice_id AND r.account_user_id = p.account_user_id
    RETURNING r.account_user_id, r.own_item_id, r.lang`);
  return r.map(x => ({ accountUserId: x.account_user_id, ownItemId: x.own_item_id, lang: x.lang }));
}

async function finish(noticeId: string, ids: string[], state: "sent" | "failed", note: string | null, now: Date) {
  if (!ids.length) return;
  await db.update(noticeRecipients).set({ state, note, doneAt: now })
    .where(and(eq(noticeRecipients.noticeId, noticeId), inArray(noticeRecipients.accountUserId, ids)));
}

async function refreshCounts(noticeId: string, now: Date) {
  await db.execute(sql`
    UPDATE notices n SET
      sent = c.sent, failed = c.failed, skipped = c.skipped,
      state = CASE WHEN n.state = 'cancelled' THEN 'cancelled' WHEN c.left = 0 THEN 'done' ELSE 'sending' END,
      finished_at = CASE WHEN c.left = 0 AND n.finished_at IS NULL THEN ${now.toISOString()}::timestamptz ELSE n.finished_at END
    FROM (
      SELECT count(*) FILTER (WHERE state = 'sent')::int AS sent,
             count(*) FILTER (WHERE state = 'failed')::int AS failed,
             count(*) FILTER (WHERE state = 'skipped')::int AS skipped,
             count(*) FILTER (WHERE state IN ('pending','working'))::int AS left
      FROM notice_recipients WHERE notice_id = ${noticeId}) c
    WHERE n.id = ${noticeId}`);
}

async function sentLastMinute(workspaceId: string, now: Date): Promise<number> {
  const r = await db.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM notice_recipients r JOIN notices n ON n.id = r.notice_id
    WHERE n.workspace_id = ${workspaceId} AND r.state IN ('sent','failed','working')
      AND r.done_at > ${new Date(now.getTime() - 60_000).toISOString()}::timestamptz`);
  return r[0]?.n ?? 0;
}

async function pool<T>(xs: T[], n: number, f: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => {
    while (i < xs.length) await f(xs[i++]);
  }));
}

async function sendBatch(ws: Workspace, notice: Notice, batch: Claimed[], origin: string | null, now: Date) {
  const [target] = await db.select({ id: items.id, shortId: items.shortId, title: items.title })
    .from(items).where(eq(items.id, notice.itemId)).limit(1);
  const [by] = notice.createdBy
    ? await db.select({ name: workspaceUsers.name }).from(workspaceUsers).where(eq(workspaceUsers.id, notice.createdBy)).limit(1)
    : [];
  const vendorName = by?.name ?? ws.name;
  const people = await db
    .select({ id: accountUsers.id, email: accountUsers.email, name: accountUsers.name, token: accountUsers.unsubToken, account: accounts.name, unsub: accountUsers.unsubscribedAll, ns: accountUsers.notifyStatus })
    .from(accountUsers).innerJoin(accounts, eq(accounts.id, accountUsers.accountId))
    .where(inArray(accountUsers.id, batch.map(b => b.accountUserId)));
  const byId = new Map(people.map(p => [p.id, p]));

  // Someone who unsubscribed after the notice was made is skipped now.
  const gone = batch.filter(b => { const p = byId.get(b.accountUserId); return !p || p.unsub || !p.ns; });
  if (gone.length) {
    await db.update(noticeRecipients).set({ state: "skipped", note: "unsubscribed", doneAt: now })
      .where(and(eq(noticeRecipients.noticeId, notice.id), inArray(noticeRecipients.accountUserId, gone.map(g => g.accountUserId))));
  }
  const live = batch.filter(b => !gone.includes(b));
  if (!target || !live.length) return;

  if (notice.channel === "email") {
    const own = new Map((await loadItemsByIds(ws.id, live.flatMap(b => b.ownItemId ? [b.ownItemId] : []))).map(r => [r.id, r]));
    const ok: string[] = [], bad: string[] = [];
    await pool(live, EMAIL_CONCURRENCY, async (b) => {
      const p = byId.get(b.accountUserId)!;
      const row = b.ownItemId ? own.get(b.ownItemId) : undefined;
      let delivered = false;
      try {
        if (row) {
          // Their own request: the same email (and loop ledger row) a status change sends.
          delivered = await emailStatus(ws, vendorName, row, { fromStatus: null, toStatus: notice.toStatus, reason: notice.message, origin });
        } else {
          // A teammate who didn't ask: told about the notice's request. No
          // conversation link: that thread is someone else's.
          delivered = await sendStatusChangeNotification({
            to: p.email, workspaceName: ws.name, vendorName, itemShortId: target.shortId, itemTitle: target.title,
            fromStatus: null, toStatus: notice.toStatus, reason: notice.message,
            productUrl: ws.productUrl, viewUrl: null, accent: ws.accent, inboundReplyAddress: null,
            unsubscribeUrl: origin ? `${origin}/api/v1/unsubscribe?u=${p.id}&t=${p.token}&scope=status` : null,
            lang: b.lang as CustomerLang,
          });
        }
      } catch (err) {
        log.error("notice email failed", { scope: "crumb/notices", err });
      }
      (delivered ? ok : bad).push(b.accountUserId);
    });
    await finish(notice.id, ok, "sent", null, now);
    await finish(notice.id, bad, "failed", emailConfigured() ? "not_delivered" : "email_not_set_up", now);
    if (bad.length && !emailConfigured()) {
      await db.update(notices).set({ lastError: "Email isn't set up on this server." }).where(eq(notices.id, notice.id));
    }
    return;
  }

  const n: HandoffNotice = {
    shortId: target.shortId, title: target.title, toStatus: notice.toStatus, message: notice.message,
    url: buildThreadUrl(ws.productUrl, target.shortId) ?? null, workspace: ws.name,
  };
  const hp: HandoffPerson[] = live.map(b => {
    const p = byId.get(b.accountUserId)!;
    return { email: p.email.trim().toLowerCase(), name: p.name, lang: b.lang as CustomerLang, accountName: p.account, asked: !!b.ownItemId };
  });
  const cfg = ws.notices as NoticeConfig | null;
  const r = notice.channel === "braze" && cfg?.braze ? await brazeHandoff(cfg.braze, n, hp, now)
    : notice.channel === "sfmc" && cfg?.sfmc ? await sfmcHandoff(cfg.sfmc, n, hp)
    : { ok: [], failed: hp.map(p => ({ email: p.email, error: "Not set up any more" })) };
  const idByEmail = new Map(live.map(b => [byId.get(b.accountUserId)!.email.trim().toLowerCase(), b.accountUserId]));
  await finish(notice.id, r.ok.map(e => idByEmail.get(e)!).filter(Boolean), "sent", null, now);
  const failedIds = r.failed.map(f => idByEmail.get(f.email)!).filter(Boolean);
  await finish(notice.id, failedIds, "failed", r.failed[0]?.error.slice(0, 200) ?? null, now);
  if (r.failed.length) await db.update(notices).set({ lastError: r.failed[0].error.slice(0, 300) }).where(eq(notices.id, notice.id));
}

// One run: each workspace's per-minute rate, minus what went out in the last
// minute, is shared evenly among its open notices, so a big notice doesn't
// hold up a small one made after it. Run it every minute.
export async function runNotices(now = new Date()): Promise<{ notices: number; sent: number; failed: number }> {
  const open = await db.select().from(notices).where(inArray(notices.state, ["queued", "sending"])).orderBy(notices.createdAt);
  const origin = originFromHeaders(new Headers());
  const byWs = new Map<string, Notice[]>();
  for (const n of open) byWs.set(n.workspaceId, [...(byWs.get(n.workspaceId) ?? []), n]);
  let left = RUN_CAP, touched = 0;
  const before = new Map<string, { sent: number; failed: number }>();
  for (const [wsId, list] of byWs) {
    if (left <= 0) break;
    const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, wsId)).limit(1);
    if (!ws) continue;
    let room = Math.min(left, budget(perMinute(ws.notices), await sentLastMinute(ws.id, now)));
    for (let k = 0; k < list.length; k++) {
      const notice = list[k];
      const share = Math.ceil(room / (list.length - k));
      before.set(notice.id, { sent: notice.sent, failed: notice.failed });
      const batch = share > 0 ? await claim(notice.id, share, now) : [];
      if (batch.length) {
        room -= batch.length;
        left -= batch.length;
        touched++;
        try {
          await sendBatch(ws, notice, batch, origin, now);
        } catch (err) {
          log.error("notice batch failed", { scope: "crumb/notices", noticeId: notice.id, err });
          await finish(notice.id, batch.map(b => b.accountUserId), "failed", "error", now);
        }
      }
      await refreshCounts(notice.id, now);
    }
  }
  let sent = 0, failed = 0;
  if (before.size) {
    const after = await db.select({ id: notices.id, sent: notices.sent, failed: notices.failed }).from(notices).where(inArray(notices.id, [...before.keys()]));
    for (const a of after) { sent += a.sent - before.get(a.id)!.sent; failed += a.failed - before.get(a.id)!.failed; }
  }
  return { notices: touched, sent, failed };
}
