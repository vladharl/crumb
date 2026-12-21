import "server-only";
import { and, desc, eq, gt, ne, sql } from "drizzle-orm";
import { db, conversations, conversationMessages } from "@crumb/db";
import { sendLineEmailReply } from "@/lib/email";
import { isBlockedSender } from "@/lib/items/delete";
import { checkRateLimitAsync } from "@/lib/rate-limit";
import { log } from "@/lib/log";
import { readLine } from "./config";
import { attachContact, findBy } from "./contacts";
import { customerSays, openConversation, recordAgentLine, type LineWorkspace } from "./engine";
import { isAutoMail, lineEmailBody, lineEmailText } from "./email-parse";
import { lineStrings } from "./strings";

// Crumb Line by email. A customer writes to the workspace's Line address (or
// to the vendor's own support@, forwarded there). The assistant reads it like
// a chat message and answers by email; the customer's answer comes back to the
// same conversation. As on the web, every conversation ends in a request, and
// a teammate answers on the request (that reply is emailed by the usual path).

// A thread goes quiet after this long: a new email starts a new conversation.
const THREAD_DAYS = 30;
// Assistant emails to one sender per hour, past which it stays quiet. A loop
// with another robot stops here even if it slips past isAutoMail.
const PER_SENDER_PER_HOUR = 6;

export type LineEmail = {
  fromEmail: string;
  fromName: string | null;
  subject: string | null;
  text: string;
  messageId: string | null;
  headers?: Record<string, string> | null;
  replyTo: string;
};

export type LineEmailResult =
  | { accepted: true; conversationId: string; replied: boolean }
  | { accepted: false; reason: "auto" | "blocked" | "empty" | "duplicate" | "busy" };

export async function handleLineEmail(ws: LineWorkspace, mail: LineEmail): Promise<LineEmailResult> {
  if (isAutoMail({ from: mail.fromEmail, subject: mail.subject, headers: mail.headers })) return { accepted: false, reason: "auto" };
  if (await isBlockedSender(ws.id, mail.fromEmail)) return { accepted: false, reason: "blocked" };
  const text = lineEmailText(mail.subject, mail.text);
  if (!text) return { accepted: false, reason: "empty" };
  if (mail.messageId && await seen(ws.id, mail.messageId)) return { accepted: false, reason: "duplicate" };

  const rl = await checkRateLimitAsync(`line-mail:${ws.id}:${mail.fromEmail}`, { capacity: PER_SENDER_PER_HOUR, refillPerSec: PER_SENDER_PER_HOUR / 3600 });
  if (!rl.ok) {
    log.info("line email from a busy sender dropped", { scope: "crumb/line", workspaceId: ws.id });
    return { accepted: false, reason: "busy" };
  }

  let conv = await openThread(ws.id, mail.fromEmail);
  const isNew = !conv;
  if (!conv) {
    conv = (await openConversation(ws, "email", { visitor: { name: mail.fromName ?? undefined }, greet: false })).conversation;
    await attachContact(conv, { email: mail.fromEmail }, readLine(ws.line).accountName);
    [conv] = await db.select().from(conversations).where(eq(conversations.id, conv.id)).limit(1);
  }

  const turn = await customerSays(ws, conv!, text, mail.messageId ? { messageId: mail.messageId } : undefined);
  const lines = turn.replies.map(r => r.body);
  if (!lines.length) return { accepted: true, conversationId: turn.conversation.id, replied: false };

  // The first answer says it's an automated assistant, in the customer's language.
  const t = lineStrings(turn.conversation.lang);
  const disclosure = isNew ? t.disclosure(ws.name) : null;
  if (disclosure) await recordAgentLine(turn.conversation.id, disclosure, { action: "disclose" }, turn.conversation.createdAt);
  const replied = await sendLineEmailReply({
    to: mail.fromEmail,
    workspaceName: ws.name,
    subject: mail.subject ?? ws.name,
    body: lineEmailBody(lines, disclosure),
    replyTo: mail.replyTo,
    inReplyTo: mail.messageId ? `<${mail.messageId}>` : null,
  });
  return { accepted: true, conversationId: turn.conversation.id, replied };
}

// The sender's open email conversation from the last THREAD_DAYS, if any.
async function openThread(workspaceId: string, email: string) {
  const who = await findBy(workspaceId, { email });
  if (!who) return null;
  const [c] = await db.select().from(conversations)
    .where(and(
      eq(conversations.workspaceId, workspaceId), eq(conversations.channel, "email"),
      eq(conversations.accountUserId, who.id), ne(conversations.status, "closed"),
      gt(conversations.updatedAt, sql`now() - make_interval(days => ${THREAD_DAYS})`),
    ))
    .orderBy(desc(conversations.updatedAt)).limit(1);
  return c ?? null;
}

async function seen(workspaceId: string, messageId: string): Promise<boolean> {
  const [r] = await db.select({ id: conversationMessages.id }).from(conversationMessages)
    .innerJoin(conversations, eq(conversations.id, conversationMessages.conversationId))
    .where(and(eq(conversations.workspaceId, workspaceId), sql`${conversationMessages.meta}->>'messageId' = ${messageId}`))
    .limit(1);
  return !!r;
}
