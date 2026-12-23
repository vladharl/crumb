import Link from "next/link";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { Card, PageHead } from "@crumb/ui";
import { db, items } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { emailConfigured } from "@/lib/email";
import { listNotices } from "@/lib/notices/db";
import { channelsReady, perMinute } from "@/lib/notices/core";
import { NewNotice } from "./NewNotice";
import { NoticeRow } from "./NoticeRow";
import s from "./notices.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Message many customers" };

export default async function Notices({ searchParams }: { searchParams?: Record<string, string | undefined> }) {
  const { workspace, user } = await getActiveSession();
  const canManage = user.role === "admin" || user.role === "pm";
  const [list, requests] = await Promise.all([
    listNotices(workspace.id),
    canManage
      ? db.select({ id: items.id, shortId: items.shortId, title: items.title, status: items.status,
          asked: sql<number>`(SELECT count(*)::int FROM items m WHERE m.merged_into_id = ${items.id} AND m.status = 'duplicate') + 1` })
        .from(items)
        .where(and(eq(items.workspaceId, workspace.id), isNull(items.mergedIntoId)))
        .orderBy(desc(items.updatedAt)).limit(400)
      : Promise.resolve([]),
  ]);
  const langs = list.length ? await db.execute<{ notice_id: string; lang: string; n: number }>(sql`
    SELECT notice_id, lang, count(*)::int AS n FROM notice_recipients
    WHERE notice_id IN (${sql.join(list.map(n => sql`${n.id}`), sql`, `)}) AND state <> 'skipped'
    GROUP BY notice_id, lang ORDER BY n DESC`) : [];
  const byNotice = new Map<string, Array<{ lang: string; n: number }>>();
  for (const r of langs) byNotice.set(r.notice_id, [...(byNotice.get(r.notice_id) ?? []), { lang: r.lang, n: r.n }]);
  const start = searchParams?.item ? requests.find(r => r.shortId === searchParams.item) : undefined;

  return (
    <div className={s.page}>
      <PageHead crumb={<Link href="/initiatives/tell" style={{ color: "inherit" }}>Tell customers</Link>} title="Message many customers" />
      {canManage && (
        <div className={s.head}>
          <NewNotice
            open={!!start || searchParams?.new === "1"}
            startItem={start?.id ?? null}
            requests={requests.map(r => ({ id: r.id, label: `${r.shortId} ${r.title}`, status: r.status, asked: r.asked }))}
            channels={channelsReady(workspace.notices)}
          />
          {user.role === "admin" && <Link href="/notices/settings" className={s.setup}>Set up</Link>}
          <span className="text-xs muted">Up to {perMinute(workspace.notices).toLocaleString("en-US")} a minute</span>
        </div>
      )}
      {canManage && !emailConfigured() && (
        <p className="text-sm muted note">Crumb can&apos;t send email right now. Notices by email won&apos;t go out.</p>
      )}
      <Card>
        {list.length === 0 ? (
          <div className="card-body"><p className="text-sm muted" style={{ margin: 0 }}>No notices yet. Tell everyone who asked for a request when it ships.</p></div>
        ) : (
          <div className={s.list}>
            {list.map(n => (
              <NoticeRow key={n.id} canManage={canManage} langs={byNotice.get(n.id) ?? []} n={{
                id: n.id, shortId: n.shortId, title: n.title, toStatus: n.toStatus, audience: n.audience, channel: n.channel,
                state: n.state, total: n.total, sent: n.sent, skipped: n.skipped, failed: n.failed, lastError: n.lastError,
                createdAt: n.createdAt.toISOString(), by: n.by,
              }} />
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
