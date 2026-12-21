import Link from "next/link";
import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { Card, CardHead, PageHead, Pill } from "@crumb/ui";
import { db, accounts, accountUsers, conversations, conversationMessages, items, workspaceUsers } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { formatDate, gmailTime } from "@/lib/timefmt";
import { isPlaceholderEmail, whoLabel } from "@/lib/line/contacts-parse";
import { Composer } from "./Composer";
import s from "../line.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Conversation" };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHANNEL: Record<string, string> = { web: "Web chat", email: "Email", sms: "Text message", whatsapp: "WhatsApp", voice: "Phone" };
const REASON: Record<string, string> = {
  asked: "The customer asked for a person.", angry: "The customer is upset.", cancel: "The customer wants to cancel.",
  billing: "A billing problem.", unclear: "The assistant couldn't answer, so a person should read it.",
  limit: "The conversation ran past 8 messages.", safety: "Someone may be in danger. Your team was paged.",
};

export default async function ConversationPage({ params }: { params: { id: string } }) {
  const { workspace, user } = await getActiveSession();
  if (!UUID_RE.test(params.id)) notFound();
  const [c] = await db.select({
    id: conversations.id, status: conversations.status, channel: conversations.channel, safety: conversations.safety,
    reason: conversations.handoffReason, lang: conversations.lang, createdAt: conversations.createdAt, visitor: conversations.visitor,
    name: accountUsers.name, email: accountUsers.email, phone: accountUsers.phone, account: accounts.name,
    shortId: items.shortId, title: items.title,
  })
    .from(conversations)
    .leftJoin(accountUsers, eq(accountUsers.id, conversations.accountUserId))
    .leftJoin(accounts, eq(accounts.id, accountUsers.accountId))
    .leftJoin(items, eq(items.id, conversations.itemId))
    .where(and(eq(conversations.id, params.id), eq(conversations.workspaceId, workspace.id)))
    .limit(1);
  if (!c) notFound();
  const messages = await db.select({ id: conversationMessages.id, role: conversationMessages.role, body: conversationMessages.body, at: conversationMessages.createdAt, by: workspaceUsers.name })
    .from(conversationMessages)
    .leftJoin(workspaceUsers, eq(workspaceUsers.id, conversationMessages.workspaceUserId))
    .where(eq(conversationMessages.conversationId, c.id))
    .orderBy(asc(conversationMessages.createdAt))
    .limit(500);
  const who = whoLabel(c);

  return (
    <div className={s.page}>
      <PageHead crumb={<Link href="/line">Conversations</Link>} title={who} />
      <div className={s.layout}>
        <Card>
          {c.status === "human" && c.reason && (
            <div style={{ padding: "16px 16px 0" }}><div className={s.safety} style={c.safety ? undefined : { borderColor: "var(--hair-strong)", color: "var(--text)", background: "var(--surface-2)" }}>{REASON[c.reason] ?? "A person should answer."}</div></div>
          )}
          <div className={s.transcript} aria-label="Transcript">
            {messages.map(m => (
              <div key={m.id} className={`${s.msg} ${s[m.role] ?? s.system}`}>
                {m.role !== "system" && <span className={s.by}>{m.role === "customer" ? who : m.role === "agent" ? "Crumb Line (assistant)" : m.by ?? "Teammate"} · {gmailTime(m.at)}</span>}
                {m.body}
              </div>
            ))}
          </div>
          <Composer id={c.id} status={c.status} canAct={user.role !== "viewer"} channel={c.channel} />
        </Card>
        <Card>
          <CardHead title="Details" after={<Pill variant={c.status === "human" ? "rust" : c.status === "open" ? "green" : undefined}>{c.status === "human" ? "Needs a person" : c.status === "open" ? "Assistant" : "Closed"}</Pill>} />
          <div className="card-body">
            <dl className={s.facts}>
              <dt>Channel</dt><dd>{CHANNEL[c.channel] ?? c.channel}</dd>
              {c.account && (<><dt>Account</dt><dd>{c.account}</dd></>)}
              {c.email && !isPlaceholderEmail(c.email) && (<><dt>Email</dt><dd>{c.email}</dd></>)}
              {c.phone && (<><dt>Mobile</dt><dd>{c.phone}</dd></>)}
              {!c.phone && (!c.email || isPlaceholderEmail(c.email)) && (<><dt>Contact</dt><dd className="muted">None given yet</dd></>)}
              {c.lang && (<><dt>Language</dt><dd>{c.lang}</dd></>)}
              <dt>Request</dt><dd>{c.shortId ? <Link href={`/thread/${c.shortId}`}>{c.shortId} {c.title}</Link> : <span className="muted">Not filed</span>}</dd>
              <dt>Started</dt><dd>{formatDate(c.createdAt)}</dd>
            </dl>
          </div>
        </Card>
      </div>
    </div>
  );
}
