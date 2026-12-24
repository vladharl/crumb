import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, asc, desc, eq, gt, isNotNull, sql } from "drizzle-orm";
import {
  db, conversations, conversationMessages, items, replies, roadmapFollows, workspaces, workspaceUsers,
  type Conversation, type ConversationMessage, type Workspace,
} from "@crumb/db";
import { createItem, SubmitterBlockedError } from "@/lib/items/create";
import { listPublicRoadmap } from "@/lib/roadmap";
import { withAiBudget } from "@/lib/ai/run";
import { hasFeature } from "@/lib/entitlements";
import { decideTurn, lineAgentConfigured } from "@/lib/ai/line";
import { aiAllowedFor, privacyFields, redactFor } from "@/lib/privacy/policy";
import { log } from "@/lib/log";
import { LINE_SOURCE } from "@/lib/feedback/source";
import { readLine, DEFAULT_GREETING, MAX_ASKS, MAX_CUSTOMER_TURNS, MAX_MESSAGE } from "./config";
import { attachContact, ensureContact, reachableByEmail, type Contact } from "./contacts";
import { extractContact } from "./contacts-parse";
import { safetyCheck } from "./safety";
import { screenMessage } from "./shield";
import { lineStrings } from "./strings";
import type { HandoffReason, TurnInput } from "./protocol";
import type { Turn } from "./turn";
import { pageSafety } from "./alerts";

// Crumb Line: one customer message in, the agent's answer out. The model only
// proposes (lib/line/protocol.ts reads and checks its answer); this module
// does the writing, and only these things: file one request per conversation,
// add the customer as a follower of a public roadmap entry, and hand the
// conversation to a person. It never changes a status, answers as a teammate,
// or shows anything but the public roadmap and the customer's own requests.

export type Channel = "web" | "email" | "sms" | "whatsapp" | "voice";
export type LineWorkspace = Pick<Workspace, "id" | "slug" | "name" | "planId" | "subscriptionStatus" | "trialEndsAt" | "aiDisabled" | "aiOffSources" | "line">;

const hash = (t: string) => createHash("sha256").update(t).digest("hex");

// `greet: false` (email): no opening message. The email channel puts the
// AI disclosure at the top of its first reply instead (lib/line/email.ts).
export async function openConversation(ws: LineWorkspace, channel: Channel, opts: { lang?: string | null; visitor?: { name?: string; business?: string }; greet?: boolean } = {}): Promise<{ conversation: Conversation; token: string; greeting: ConversationMessage[] }> {
  const token = randomBytes(24).toString("base64url");
  const [conversation] = await db.insert(conversations).values({
    workspaceId: ws.id, channel, tokenHash: hash(token), lang: opts.lang?.slice(0, 8) ?? null,
    visitor: clipVisitor(opts.visitor),
  }).returning();
  if (opts.greet === false) return { conversation: conversation!, token, greeting: [] };
  const line = readLine(ws.line);
  const t = lineStrings(opts.lang);
  // The admin's own first message, else ours in the visitor's language.
  const custom = line.greeting !== DEFAULT_GREETING ? line.greeting : t.greeting;
  const greeting = await say(conversation!.id, "agent", `${t.disclosure(ws.name)} ${custom}`, { action: "greet" });
  return { conversation: conversation!, token, greeting: [greeting] };
}

export async function conversationByToken(workspaceId: string, token: string): Promise<Conversation | null> {
  if (!token || token.length > 100) return null;
  const [c] = await db.select().from(conversations)
    .where(and(eq(conversations.workspaceId, workspaceId), eq(conversations.tokenHash, hash(token)))).limit(1);
  return c ?? null;
}

// What the customer sees: no system lines, no teammate names.
// What the customer's page shows: their messages, the assistant's, and the
// team's public replies on the request this chat filed (teammates answer
// there, in the request's thread, never in a separate chat tool).
export async function publicTranscript(conv: Pick<Conversation, "id" | "itemId" | "createdAt">) {
  const [rows, team] = await Promise.all([
    db.select({ id: conversationMessages.id, role: conversationMessages.role, body: conversationMessages.body, at: conversationMessages.createdAt })
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, conv.id))
      .orderBy(asc(conversationMessages.createdAt)).limit(200),
    conv.itemId
      ? db.select({ id: replies.id, body: replies.body, at: replies.createdAt }).from(replies)
          .where(and(eq(replies.itemId, conv.itemId), eq(replies.internal, false), isNotNull(replies.workspaceUserId), gt(replies.createdAt, conv.createdAt)))
          .orderBy(asc(replies.createdAt)).limit(100)
      : Promise.resolve([]),
  ]);
  const out = [
    ...rows.filter(r => r.role !== "system").map(r => ({ id: r.id, from: r.role === "customer" ? "you" as const : r.role === "teammate" ? "team" as const : "assistant" as const, body: r.body, at: r.at })),
    ...team.map(r => ({ id: r.id, from: "team" as const, body: r.body, at: r.at })),
  ];
  out.sort((a, b) => a.at.getTime() - b.at.getTime());
  return out.map(m => ({ ...m, at: m.at.toISOString() }));
}

// A line the assistant sent outside a turn (the email disclosure), so the
// chat log shows what the customer read.
// `at` places it in the log (the disclosure goes first, though it is only
// known once the customer's language is).
export async function recordAgentLine(conversationId: string, body: string, meta?: Record<string, unknown>, at?: Date) {
  const [m] = await db.insert(conversationMessages).values({ conversationId, role: "agent", body, meta: meta ?? null, ...(at ? { createdAt: at } : {}) }).returning();
  return m!;
}

async function say(conversationId: string, role: "customer" | "agent" | "teammate" | "system", body: string, meta?: Record<string, unknown>, workspaceUserId?: string) {
  const [m] = await db.insert(conversationMessages).values({ conversationId, role, body, meta: meta ?? null, workspaceUserId: workspaceUserId ?? null }).returning();
  return m!;
}

// Conversations started today, for the daily cap.
async function startedToday(workspaceId: string): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(conversations)
    .where(and(eq(conversations.workspaceId, workspaceId), gt(conversations.createdAt, sql`now() - interval '1 day'`)));
  return r?.n ?? 0;
}

export type TurnResult = { replies: ConversationMessage[]; conversation: Conversation };

// `customerMeta` is kept on the customer's message (the email channel's Message-ID,
// so a provider retry is answered once).
export async function customerSays(ws: LineWorkspace, convIn: Conversation, rawText: string, customerMeta?: Record<string, unknown>): Promise<TurnResult> {
  const line = readLine(ws.line);
  const privacy = await privacyFields(ws.id);
  // Hidden characters out, tricks named and counted (lib/line/shield.ts).
  const screen = screenMessage(rawText.slice(0, MAX_MESSAGE), await strikesSoFar(convIn.id));
  const text = redactFor(privacy, screen.clean);
  let conv = convIn;
  const out: ConversationMessage[] = [];

  if (conv.status === "closed") conv = await patch(conv, { status: "open", handoffReason: null });
  const said = { ...(customerMeta ?? {}), ...(screen.tricks.length ? { injection: screen.tricks } : {}) };
  await say(conv.id, "customer", text, Object.keys(said).length ? said : undefined);
  conv = await patch(conv, { lastCustomerAt: new Date() });

  // An email or a number in the message: that's who this is.
  const given = extractContact(rawText);
  let contact: Contact | null = null;
  if (given.email || given.phone) {
    contact = await attachContact(conv, given, line.accountName);
    conv = await reload(conv.id);
  }

  // A person has it: the agent stays quiet, the teammate answers.
  if (conv.status === "human") {
    if (conv.itemId) await addToRequest(conv, text);
    return { replies: out, conversation: conv };
  }

  const t = lineStrings(conv.lang);

  // Safety comes before any model.
  const hit = safetyCheck(rawText);
  if (hit) {
    conv = await handOff(ws, conv, "safety", text, hit);
    out.push(await say(conv.id, "agent", t.safety, { action: "handoff", reason: "safety", kind: hit }));
    return { replies: out, conversation: conv };
  }

  // Steered at twice: the assistant stops for this chat. No model call; the
  // messages land on a request the team sees, with no page and no handoff.
  if (screen.locked) {
    if (!conv.itemId) {
      await fileRequest(ws, conv, { title: `Blocked chat: ${firstWords(text)}`, body: await saidSoFar(conv.id, text), type: "question" });
      conv = await reload(conv.id);
    } else await addToRequest(conv, text);
    out.push(await say(conv.id, "agent", t.locked, { action: "locked", strikes: screen.strikes }));
    return { replies: out, conversation: conv };
  }

  const turns = await customerTurns(conv.id);
  if (turns > MAX_CUSTOMER_TURNS) {
    conv = await handOff(ws, conv, "limit", text);
    out.push(await say(conv.id, "agent", t.handoff, { action: "handoff", reason: "limit" }));
    return { replies: out, conversation: conv };
  }

  // Only contact details, after the request was filed: thank them.
  if (contact && conv.itemId && fewWords(stripContact(rawText))) {
    out.push(await say(conv.id, "agent", t.gotContact, { action: "contact" }));
    return { replies: out, conversation: conv };
  }

  const turn = await decide(ws, conv, contact, line);
  if (!turn) {
    // No model (Cloud AI off, cap reached, or the model failed): the message
    // still reaches a person.
    const capped = (await startedToday(ws.id)) > line.dailyCap;
    conv = await handOff(ws, conv, "unclear", text);
    out.push(await say(conv.id, "agent", capped ? t.busy : t.fallback, { action: "fallback" }));
    return { replies: out, conversation: conv };
  }

  const decision = turn.decision;
  if (decision.lang && decision.lang !== conv.lang) conv = await patch(conv, { lang: decision.lang });
  // The check's result stays on the message, with the model's own words when
  // fixed words went out instead, for the team and for later evals.
  const meta: Record<string, unknown> = { action: decision.action, check: turn.check };
  if (turn.modelReply && !turn.check.ok) meta.modelReply = turn.modelReply;
  let reply = decision.reply;

  switch (decision.action) {
    case "ask":
    case "answer":
    case "outside":
      if (conv.itemId && decision.action === "answer") await addToRequest(conv, text);
      break;
    case "file":
    case "match": {
      const filed = await fileRequest(ws, conv, {
        title: decision.title || firstWords(text),
        body: decision.body || text,
        type: decision.type ?? "idea",
        roadmapId: decision.roadmapId,
      });
      conv = await reload(conv.id);
      meta.itemShortId = filed?.shortId ?? null;
      if (decision.roadmapId) meta.roadmapId = decision.roadmapId;
      const who = await ensureContact(conv, line.accountName);
      if (!reachableByEmail(who) && !who.phone) reply = `${reply} ${lineStrings(decision.lang ?? conv.lang).askContact}`;
      break;
    }
    case "sales":
    case "handoff": {
      const reason: HandoffReason = decision.action === "sales" ? "sales" : decision.handoffReason ?? "asked";
      // A safety handoff files its own "Safety alert" request in handOff.
      if (!conv.itemId && reason !== "safety") {
        const title = decision.title || firstWords(text);
        await fileRequest(ws, conv, { title: reason === "sales" ? `Sales: ${title}` : title, body: decision.body || text, type: decision.type ?? "question" });
      }
      conv = await handOff(ws, await reload(conv.id), reason, text);
      meta.reason = reason;
      break;
    }
  }

  out.push(await say(conv.id, "agent", reply, meta));
  conv = await patch(conv, { agentTurns: conv.agentTurns + 1 });
  return { replies: out, conversation: conv };
}

// The only request the assistant may talk about: the one this chat filed.
// Never a person's other requests, whoever they say they are: the model only
// ever holds what this customer already gave it, so a prompt injection has
// nothing to leak.
async function ownRequests(conv: Conversation) {
  const cols = { shortId: items.shortId, title: items.title, status: items.status };
  return conv.itemId ? db.select(cols).from(items).where(eq(items.id, conv.itemId)).limit(1) : [];
}

async function decide(ws: LineWorkspace, conv: Conversation, contact: Contact | null, line: ReturnType<typeof readLine>): Promise<Turn | null> {
  if (!lineAgentConfigured() || !hasFeature(ws, "ai_agents") || !aiAllowedFor(ws, LINE_SOURCE)) return null;
  if ((await startedToday(ws.id)) > line.dailyCap) return null;

  const [history, roadmap, own, filed] = await Promise.all([
    db.select({ role: conversationMessages.role, body: conversationMessages.body, meta: conversationMessages.meta })
      .from(conversationMessages).where(eq(conversationMessages.conversationId, conv.id))
      .orderBy(asc(conversationMessages.createdAt)).limit(60),
    listPublicRoadmap(ws.id, { shippedLimit: 10 }),
    ownRequests(conv),
    conv.itemId ? db.select({ title: items.title }).from(items).where(eq(items.id, conv.itemId)).limit(1) : Promise.resolve([]),
  ]);

  const input: TurnInput = {
    workspaceName: ws.name,
    history: history.filter(h => h.role !== "system").map(h => ({ role: h.role as "customer" | "agent" | "teammate", body: h.body })),
    roadmap: roadmap.map(r => ({ id: r.id, name: r.name, lane: r.lane })),
    own,
    asksSoFar: history.filter(h => h.role === "agent" && (h.meta as { action?: string } | null)?.action === "ask").length,
    maxAsks: MAX_ASKS,
    filed: filed[0] ? { title: filed[0].title } : null,
    contacts: { sales: line.salesContact, support: line.supportContact },
  };
  try {
    const r = await withAiBudget(ws, () => decideTurn(input), { metric: "line_ai" });
    return r.ok ? r.value : null;
  } catch (e) {
    log.error("line agent turn failed", { scope: "crumb/line", error: String(e) });
    return null;
  }
}

// File this conversation's request (once). Matching a roadmap entry files it
// too, under that initiative, so the team counts the demand, and makes the
// customer a follower of the entry.
async function fileRequest(ws: LineWorkspace, conv: Conversation, d: { title: string; body: string; type: "bug" | "idea" | "question"; roadmapId?: string }) {
  if (conv.itemId) return null;
  const line = readLine(ws.line);
  const who = await ensureContact(conv, line.accountName);
  try {
    const item = await createItem({
      workspaceId: ws.id,
      workspace: ws,
      accountId: who.accountId,
      accountName: who.accountName,
      submitterId: who.id,
      submitterName: who.name,
      type: d.type,
      title: d.title,
      body: d.body,
      source: LINE_SOURCE,
    });
    await db.update(conversations).set({ itemId: item.id, updatedAt: new Date() }).where(eq(conversations.id, conv.id));
    if (d.roadmapId) {
      await db.update(items).set({ initiativeId: d.roadmapId }).where(and(eq(items.id, item.id), eq(items.workspaceId, ws.id)));
      await db.insert(roadmapFollows).values({ workspaceId: ws.id, initiativeId: d.roadmapId, accountUserId: who.id }).onConflictDoNothing();
    }
    await say(conv.id, "system", `Filed ${item.shortId}`, { itemShortId: item.shortId });
    return item;
  } catch (e) {
    if (e instanceof SubmitterBlockedError) return null;
    throw e;
  }
}

// Later messages in a conversation that already filed its request land on
// that request's thread, so the team reads them where they work.
async function addToRequest(conv: Conversation, text: string) {
  if (!conv.itemId || !conv.accountUserId || !text) return;
  await db.insert(replies).values({ itemId: conv.itemId, accountUserId: conv.accountUserId, body: text, internal: false });
}

// The assistant stops answering and the team takes it from the request. Every
// chat ends in a request, so a handoff with nothing filed files one first.
async function handOff(ws: LineWorkspace, conv: Conversation, reason: HandoffReason, lastText: string, kind?: string): Promise<Conversation> {
  const safety = reason === "safety";
  if (!conv.itemId) {
    const body = await saidSoFar(conv.id, lastText);
    await fileRequest(ws, conv, { title: safety ? `Safety alert: ${firstWords(lastText)}` : firstWords(lastText), body, type: "question" });
    conv = await reload(conv.id);
  }
  const next = await patch(conv, { status: "human", handoffReason: reason, safety: conv.safety || safety });
  await say(conv.id, "system", safety ? `Safety alert (${kind ?? "flagged"}). Team paged.` : `Handed to a person (${reason}).`, { reason, kind });
  if (safety) void pageSafety(ws, next, lastText).catch(e => log.error("line safety page failed", { scope: "crumb/line", error: String(e) }));
  return next;
}

async function saidSoFar(conversationId: string, fallback: string): Promise<string> {
  const said = await db.select({ body: conversationMessages.body }).from(conversationMessages)
    .where(and(eq(conversationMessages.conversationId, conversationId), eq(conversationMessages.role, "customer")))
    .orderBy(asc(conversationMessages.createdAt)).limit(20);
  return said.map(r => r.body).join("\n\n") || fallback;
}

// Strikes in a chat: customer messages with tricks in them, and replies the
// output shield caught leaking (lib/line/turn.ts).
async function strikesSoFar(conversationId: string): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(conversationMessages)
    .where(and(eq(conversationMessages.conversationId, conversationId),
      sql`((${conversationMessages.meta} -> 'injection') is not null or (${conversationMessages.meta} -> 'check' ->> 'leak') = 'true')`));
  return r?.n ?? 0;
}

async function customerTurns(conversationId: string): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(conversationMessages)
    .where(and(eq(conversationMessages.conversationId, conversationId), eq(conversationMessages.role, "customer")));
  return r?.n ?? 0;
}

async function patch(conv: Conversation, set: Partial<Conversation>): Promise<Conversation> {
  const [c] = await db.update(conversations).set({ ...set, updatedAt: new Date() }).where(eq(conversations.id, conv.id)).returning();
  return c!;
}

async function reload(id: string): Promise<Conversation> {
  const [c] = await db.select().from(conversations).where(eq(conversations.id, id)).limit(1);
  return c!;
}

// ── small helpers ─────────────────────────────────────────────

function clipVisitor(v?: { name?: string; business?: string }) {
  const out: { name?: string; business?: string } = {};
  if (v?.name?.trim()) out.name = v.name.trim().slice(0, 80);
  if (v?.business?.trim()) out.business = v.business.trim().slice(0, 120);
  return out;
}

function firstWords(text: string): string {
  const s = text.replace(/\s+/g, " ").trim();
  return s.length > 80 ? `${s.slice(0, 79)}…` : s || "Message from the chat assistant";
}

function stripContact(text: string): string {
  return text.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, " ").replace(/(?:\+|00)?\d[\d\s().-]{8,20}\d/g, " ").trim();
}

// "sure, it's …", "my number is …": nothing but the contact itself.
function fewWords(text: string): boolean {
  return text.split(/[^\p{L}\p{N}']+/u).filter(Boolean).length <= 4;
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

// The workspace behind /<slug>/talk and the public Crumb Line API, only while
// an admin has Crumb Line on.
export async function lineWorkspace(slug: string): Promise<LineWorkspace | null> {
  if (!SLUG_RE.test(slug)) return null;
  const [ws] = await db.select({
    id: workspaces.id, slug: workspaces.slug, name: workspaces.name, planId: workspaces.planId,
    subscriptionStatus: workspaces.subscriptionStatus, trialEndsAt: workspaces.trialEndsAt, aiDisabled: workspaces.aiDisabled,
    aiOffSources: workspaces.aiOffSources, line: workspaces.line,
  }).from(workspaces).where(eq(workspaces.slug, slug)).limit(1);
  return ws && readLine(ws.line).enabled ? ws : null;
}
