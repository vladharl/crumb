import Link from "next/link";
import { and, desc, eq, sql } from "drizzle-orm";
import { Card, PageHead, Pill } from "@crumb/ui";
import { db, accounts, accountUsers, conversations, items } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { gmailTime } from "@/lib/timefmt";
import { readLine } from "@/lib/line/config";
import { whoLabel } from "@/lib/line/contacts-parse";
import { StatusPick } from "./StatusPick";
import s from "./line.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Conversations" };

const FILTERS = ["human", "open", "closed", "all"] as const;
type Filter = (typeof FILTERS)[number];

export default async function Conversations({ searchParams }: { searchParams?: { status?: string } }) {
  const { workspace } = await getActiveSession();
  const status: Filter = FILTERS.includes(searchParams?.status as Filter) ? (searchParams!.status as Filter) : "human";
  const last = sql<string | null>`(SELECT m.body FROM conversation_messages m WHERE m.conversation_id = ${conversations.id} AND m.role <> 'system' ORDER BY m.created_at DESC LIMIT 1)`;
  const rows = await db.select({
    id: conversations.id, status: conversations.status, channel: conversations.channel, safety: conversations.safety,
    reason: conversations.handoffReason, at: conversations.updatedAt, visitor: conversations.visitor,
    name: accountUsers.name, email: accountUsers.email, phone: accountUsers.phone, account: accounts.name,
    shortId: items.shortId, last,
  })
    .from(conversations)
    .leftJoin(accountUsers, eq(accountUsers.id, conversations.accountUserId))
    .leftJoin(accounts, eq(accounts.id, accountUsers.accountId))
    .leftJoin(items, eq(items.id, conversations.itemId))
    .where(and(eq(conversations.workspaceId, workspace.id), status === "all" ? undefined : eq(conversations.status, status)))
    .orderBy(desc(conversations.safety), desc(conversations.updatedAt))
    .limit(200);
  const on = readLine(workspace.line).enabled;

  return (
    <div className={s.page}>
      <PageHead title="Conversations" lede="What customers told Crumb Line, the assistant they talk to instead of a form." />
      <div className={s.head}>
        <StatusPick value={status} />
        {!on && <span className="text-sm note">Crumb Line is off. <Link href="/settings/line">Turn it on</Link></span>}
      </div>
      <Card>
        {rows.length === 0 ? (
          <div className="card-body"><p className="text-sm muted" style={{ margin: 0 }}>{status === "human" ? "Nobody is waiting for a person." : "No conversations here yet."}</p></div>
        ) : (
          <div className={s.list}>
            {rows.map(r => {
              const who = whoLabel(r);
              return (
                <Link key={r.id} href={`/line/${r.id}`} className={s.row}>
                  <span className={s.who}>
                    {r.safety && <Pill variant="rust" dot>Safety</Pill>}
                    <span className="truncate">{who}</span>
                    {r.account && <span className={s.meta}>· {r.account}</span>}
                  </span>
                  <span className={s.side}>
                    {r.shortId && <span className={s.meta}>{r.shortId}</span>}
                    <Pill variant={r.status === "human" ? "rust" : r.status === "open" ? "green" : undefined}>{STATUS_LABEL[r.status] ?? r.status}</Pill>
                    <span className={s.meta}>{gmailTime(r.at)}</span>
                  </span>
                  {r.last && <span className={s.snippet}>{r.last}</span>}
                </Link>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}

const STATUS_LABEL: Record<string, string> = { human: "Needs a person", open: "Assistant", closed: "Closed" };
