import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { db, items, workspaceUsers, type Conversation } from "@crumb/db";
import { sendVendorNudge } from "@/lib/email";
import { notifyWorkspaceChannel } from "@/lib/notify/chat";
import { originFromHeaders } from "@/lib/origin";
import { readLine } from "./config";
import type { LineWorkspace } from "./engine";

// A Crumb Line message looked like someone may be in danger. Email the people
// the admin named (Settings, Crumb Line), or every admin, right away, and post
// to the team's chat channel. Not paced or batched: these are rare and urgent.
export async function pageSafety(ws: LineWorkspace, conv: Conversation, text: string): Promise<void> {
  const line = readLine(ws.line);
  const to = line.safetyEmails.length
    ? line.safetyEmails
    : (await db.select({ email: workspaceUsers.email }).from(workspaceUsers)
        .where(and(eq(workspaceUsers.workspaceId, ws.id), eq(workspaceUsers.role, "admin"), isNull(workspaceUsers.deactivatedAt))))
        .map(r => r.email);
  const origin = originFromHeaders(new Headers());
  // The request the chat filed: the team reads the chat log in its Trail.
  const [item] = conv.itemId ? await db.select({ shortId: items.shortId }).from(items).where(eq(items.id, conv.itemId)).limit(1) : [];
  const url = origin && item ? `${origin}/thread/${item.shortId}` : null;
  const headline = "Safety alert: a customer may need help now";
  await Promise.all(to.map(email => sendVendorNudge({
    to: email,
    workspaceName: ws.name,
    subject: `[${ws.name}] ${headline}`,
    headline,
    itemShortId: item?.shortId ?? "Chat assistant",
    itemTitle: "The assistant stopped and filed this for your team. The chat is in the request's Trail.",
    body: text.slice(0, 1000),
    dashboardThreadUrl: url,
  })));
  void notifyWorkspaceChannel(ws.id, {
    kind: "new_submission",
    shortId: item?.shortId ?? "Chat assistant",
    title: `${headline}: ${text.slice(0, 200)}`,
    type: "question",
    accountName: conv.visitor.business ?? "Chat assistant",
    submitterName: conv.visitor.name ?? "Customer",
    url,
  });
}
