import "server-only";
import { db, items, accounts, accountUsers, replies, replyMentions, workspaceUsers, billingCustomers, phiIncidents, fixRuns, conversations, queues, type Workspace, type WorkspaceUser } from "@crumb/db";
import { and, desc, eq, gt, isNotNull, isNull, notInArray, or, sql } from "drizzle-orm";
import { CLOSED_STATUSES } from "@crumb/ui";
import { lastTurnSideSql, loopOpenSql, notMergedSql } from "./loop-sql";
import { engDoneUntold } from "./loop";
import { emailConfigured } from "./email";
import { unsentEmails } from "./email-health";
import { disconnectNotice } from "./integrations/revoke";
import type { Provider } from "./integrations/state";
import { permsFor } from "./permissions-db";
import { can, permName } from "./permissions";
import { openRequests } from "./team/requests";
import { formatArr } from "./priority";
import { renewalLabel, withinDays } from "./pipeline";
import { formatDate } from "./timefmt";
import { promiseDueSql } from "./promise-sql";
import { answerDueMs } from "./reply-due";
import { isPhiReviewer } from "./privacy/phi-gate";
import { loadProposals } from "./agent/proposals";
import { isDemo } from "./demo";
import { whyText } from "./fix/words";
import { readFixAuto } from "./fix/auto";

// "Waiting on you" (/needs-you): the things that wait on this teammate to act, in place of the
// old notification bell. Each one says what to do and links to where it's
// done; it leaves the list by itself once it's done (the customer got a reply,
// the idea was approved, the integration was reconnected). "Later" hides one
// for a day in this browser (components/NeedsYou.tsx), so it's keyed.
//
// Who sees what: replies and mentions follow the assignee (unassigned work
// goes to admins and PMs); tickets that are done and portal ideas go to
// admins and PMs; integration and billing fixes go to admins.

export type NeedsSection = "inbox" | "settings" | "team";

export type NeedsItem = {
  key: string;
  kind: "reply" | "mention" | "shipped" | "portal" | "integration" | "billing" | "phi" | "line" | "agent" | "fix" | "promise" | "email" | "access";
  section: NeedsSection;
  title: string;
  sub: string;
  // The sub line without the request's title, for when it sits under another
  // action on the same request (lib/needs-group.ts).
  note?: string;
  href: string;
  action: string;
  at: string; // ISO
  // Who is waiting: "$380k · renews in 21d". Replies only.
  worth?: string;
  // Their renewal is within 30 days: these replies go first.
  soon?: boolean;
  // When the answer is due (epoch ms), and whether nobody has taken it.
  due?: number;
  nobody?: boolean;
  // A background reviewer proposal (lib/agent): answered with Yes or No in
  // place, through POST /api/v1/agent/proposals/<id>.
  proposal?: { id: string };
};

const CLOSED = [...CLOSED_STATUSES];
// Why the assistant handed a Crumb Line conversation over, as the end of
// "<customer> …".
const LINE_REASON: Record<string, string> = {
  asked: "asked for a person", angry: "is upset", cancel: "wants to cancel", billing: "has a billing problem", sales: "has a sales question",
  unclear: "needs a person to read their message", limit: "is still talking after 8 messages", safety: "may need help now",
};
const MAX_PER_KIND = 12;
// Replies are counted beside the list, so they are not cut at a dozen.
const MAX_REPLIES = 100;
const MENTION_DAYS = 14;

const PROVIDERS: Provider[] = ["slack", "linear", "jira", "github", "hubspot", "salesforce", "discord"];
const PROVIDER_LABEL: Record<Provider, string> = {
  slack: "Slack", linear: "Linear", jira: "Jira", github: "GitHub", hubspot: "HubSpot", salesforce: "Salesforce", discord: "Discord",
};

export async function loadNeedsYou(ws: Workspace, user: WorkspaceUser): Promise<NeedsItem[]> {
  const perms = await permsFor(user);
  const showArr = can(perms, "arr.view");
  const now = Date.now();
  // The demo's visitor is a viewer, but sees the list a PM would: it's the
  // point of the page. Acting on it stays refused (lib/auth, the routes).
  const lead = can(perms, "requests.edit") || isDemo(ws);
  const admin = can(perms, "connections.manage");

  // Open, not merged, and yours: assigned to you, or unassigned for a lead.
  const mine = lead
    ? or(eq(items.assigneeId, user.id), isNull(items.assigneeId))
    : eq(items.assigneeId, user.id);
  const openMine = and(
    eq(items.workspaceId, ws.id),
    notInArray(items.status, CLOSED),
    isNull(items.mergedIntoId),
    mine,
  );

  // When the customer last wrote (non-internal reply from their side).
  const customerAt = sql<Date>`(SELECT MAX(r.created_at) FROM replies r WHERE r.item_id = ${items.id} AND r.internal = false AND r.workspace_user_id IS NULL)`;

  const [waiting, promised, mentions, done, portal, unmatched] = await Promise.all([
    // The inbox's "To answer": no answer yet, or the customer wrote last.
    db.select({
      shortId: items.shortId,
      title: items.title,
      account: accounts.name,
      arrCents: accounts.arrCents,
      renewalDate: accounts.renewalDate,
      firstDueAt: items.replyDueAt,
      teamHours: queues.replyTargetHours,
      answered: sql<boolean>`EXISTS (SELECT 1 FROM replies r WHERE r.item_id = ${items.id} AND r.internal = false AND r.workspace_user_id IS NOT NULL)`,
      owned: sql<boolean>`${items.assigneeId} IS NOT NULL`,
      wroteAt: customerAt,
      createdAt: items.createdAt,
    })
      .from(items)
      .innerJoin(accounts, eq(accounts.id, items.accountId))
      .leftJoin(queues, eq(queues.id, items.queueId))
      // A Crumb Line conversation waiting on a person shows once, as itself.
      .where(and(openMine, sql`${lastTurnSideSql(items.id)} IS DISTINCT FROM 'vendor'`,
        sql`NOT EXISTS (SELECT 1 FROM conversations c WHERE c.item_id = ${items.id} AND c.status = 'human')`))
      .orderBy(sql`coalesce(${customerAt}, ${items.createdAt})`)
      .limit(MAX_REPLIES),

    // What you told a customer you'd do, now that its day is here or it's done.
    db.select({
      shortId: items.shortId, title: items.title, who: accountUsers.name, dueAt: items.promiseDueAt, updatedAt: items.updatedAt,
    })
      .from(items)
      .innerJoin(accountUsers, eq(accountUsers.id, items.submitterId))
      .where(and(
        eq(items.workspaceId, ws.id), isNull(items.mergedIntoId), eq(items.promiseById, user.id), promiseDueSql(),
        // The shipped email already told them.
        sql`NOT (${items.promiseOnShip} AND EXISTS (SELECT 1 FROM customer_notifications c WHERE c.item_id = ${items.id} AND c.kind = 'status' AND c.to_status IN ('shipped', 'declined')))`,
      ))
      .orderBy(items.promiseDueAt)
      .limit(MAX_PER_KIND),

    // Internal notes that tag you, with no reply of yours on that request since.
    db.select({
      replyId: replies.id,
      shortId: items.shortId,
      title: items.title,
      who: workspaceUsers.name,
      at: replies.createdAt,
    })
      .from(replyMentions)
      .innerJoin(replies, eq(replies.id, replyMentions.replyId))
      .innerJoin(items, eq(items.id, replies.itemId))
      .leftJoin(workspaceUsers, eq(workspaceUsers.id, replies.workspaceUserId))
      .where(and(
        eq(replyMentions.workspaceUserId, user.id),
        eq(items.workspaceId, ws.id),
        gt(replies.createdAt, sql`now() - make_interval(days => ${MENTION_DAYS})`),
        sql`NOT EXISTS (SELECT 1 FROM replies r2 WHERE r2.item_id = ${items.id} AND r2.workspace_user_id = ${user.id} AND r2.created_at > ${replies.createdAt})`,
      ))
      .orderBy(desc(replies.createdAt))
      .limit(MAX_PER_KIND),

    // The linked ticket is done, and the customer hasn't heard.
    lead
      ? db.select({
          shortId: items.shortId,
          title: items.title,
          status: items.status,
          provider: items.externalProvider,
          ticket: items.externalTicketId,
          externalStatus: items.externalStatus,
          syncedAt: items.externalSyncedAt,
          notifiedAt: sql<Date | null>`(SELECT MAX(cn.sent_at) FROM customer_notifications cn WHERE cn.item_id = ${items.id})`,
        })
          .from(items)
          .where(and(openMine, isNotNull(items.externalProvider), sql`lower(trim(${items.externalStatus})) IN ('done', 'completed', 'closed', 'resolved')`))
          .orderBy(desc(items.externalSyncedAt))
          .limit(MAX_PER_KIND * 2)
      : Promise.resolve([]),

    // Ideas posted on the portal that wait for approval.
    lead
      ? db.select({ shortId: items.shortId, title: items.title, at: items.createdAt, who: accountUsers.name })
          .from(items)
          .leftJoin(accountUsers, eq(accountUsers.id, items.submitterId))
          .where(and(eq(items.workspaceId, ws.id), eq(items.portalState, "pending"), isNull(items.mergedIntoId)))
          .orderBy(desc(items.createdAt))
          .limit(MAX_PER_KIND)
      : Promise.resolve([]),

    // Paying Stripe customers that no account claims: their ARR isn't counted.
    admin && ws.billingStripeKey
      ? db.select({ n: sql<number>`count(*)::int` })
          .from(billingCustomers)
          .where(and(
            eq(billingCustomers.workspaceId, ws.id),
            isNull(billingCustomers.accountId),
            eq(billingCustomers.ignored, false),
            gt(billingCustomers.arrCents, 0),
          ))
      : Promise.resolve([{ n: 0 }]),
  ]);

  const out: NeedsItem[] = [];
  const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : new Date(0).toISOString());

  // What a waiting customer is worth, when they renew, and when the answer is due.
  const waitFacts = (r: { arrCents: number; renewalDate: Date | null; owned: boolean; wroteAt: Date | string; teamHours: number | null; firstDueAt: Date | null; answered?: boolean }) => {
    const renewal = r.renewalDate?.getTime() ?? null;
    const label = withinDays(renewal, 90, now) ? renewalLabel(renewal, now) : null;
    const worth = [showArr && r.arrCents > 0 ? formatArr(r.arrCents, " ARR") : null, label].filter(Boolean).join(" · ");
    return {
      ...(worth ? { worth } : {}),
      ...(r.owned ? {} : { nobody: true }),
      due: answerDueMs({
        sinceMs: new Date(r.wroteAt).getTime(), targetHours: r.teamHours ?? ws.firstReplyTargetHours ?? 24,
        firstDueMs: r.firstDueAt?.getTime() ?? null, answeredBefore: r.answered,
      }) ?? undefined,
      ...(withinDays(renewal, 30, now) ? { soon: true } : {}),
    };
  };

  for (const r of waiting) {
    out.push({
      ...waitFacts({ ...r, wroteAt: r.wroteAt ?? r.createdAt }),
      key: `reply:${r.shortId}:${iso(r.wroteAt ?? r.createdAt)}`,
      kind: "reply", section: "inbox",
      title: r.wroteAt ? `${r.account} replied` : `${r.account} asked`,
      sub: r.title,
      href: `/thread/${r.shortId}`,
      action: "Reply",
      at: iso(r.wroteAt ?? r.createdAt),
    });
  }
  for (const p of promised) {
    out.push({
      key: `promise:${p.shortId}:${iso(p.dueAt ?? p.updatedAt)}`,
      kind: "promise", section: "inbox",
      title: p.title,
      sub: p.dueAt ? `You said you'd write to ${p.who} by ${formatDate(p.dueAt, { utc: true })}` : `It's done. You said you'd write to ${p.who}`,
      href: `/thread/${p.shortId}`,
      action: "Write back",
      at: iso(p.dueAt ?? p.updatedAt),
    });
  }
  for (const m of mentions) {
    out.push({
      key: `mention:${m.replyId}`,
      kind: "mention", section: "inbox",
      title: `${m.who ?? "A teammate"} mentioned you`,
      sub: m.title,
      href: `/thread/${m.shortId}`,
      action: "Open",
      at: iso(m.at),
    });
  }
  for (const d of done) {
    if (!engDoneUntold({
      status: d.status,
      externalProvider: d.provider,
      externalStatus: d.externalStatus,
      externalSyncedAtIso: d.syncedAt ? new Date(d.syncedAt).toISOString() : null,
      lastNotifiedAtIso: d.notifiedAt ? new Date(d.notifiedAt).toISOString() : null,
    })) continue;
    if (out.filter((o) => o.kind === "shipped").length >= MAX_PER_KIND) break;
    out.push({
      key: `shipped:${d.shortId}:${iso(d.syncedAt)}`,
      kind: "shipped", section: "inbox",
      title: `${d.ticket ?? "The ticket"} is done. Tell the customer?`,
      sub: d.title,
      href: `/thread/${d.shortId}`,
      // With email off Crumb can't tell anyone, so it doesn't offer to.
      action: emailConfigured() ? "Tell them" : "Open",
      at: iso(d.syncedAt),
    });
  }
  for (const p of portal) {
    out.push({
      key: `portal:${p.shortId}`,
      kind: "portal", section: "inbox",
      title: "New idea waits for approval",
      sub: p.who ? `${p.title} · ${p.who}` : p.title,
      ...(p.who ? { note: p.who } : {}),
      href: `/thread/${p.shortId}`,
      action: "Review",
      at: iso(p.at),
    });
  }
  // Someone asked for access: the same ones Team & roles shows on top.
  if (can(perms, "team.manage")) {
    for (const r of await openRequests(ws.id)) {
      if (r.memberId === user.id) continue;
      out.push({
        key: `access:${r.id}`, kind: "access", section: "team",
        title: `${r.name} asks for “${permName(r.perm)}”`, sub: r.why,
        href: "/settings/team", action: "Answer", at: r.at,
      });
    }
  }
  if (admin) {
    for (const provider of PROVIDERS) {
      const n = disconnectNotice(ws, provider);
      if (!n) continue;
      out.push({
        key: `integration:${provider}:${iso(n.at)}`,
        kind: "integration", section: "settings",
        title: `${PROVIDER_LABEL[provider]} stopped working`,
        sub: "It no longer accepts Crumb's access",
        href: `/settings/integrations#${provider}`,
        action: "Reconnect",
        at: iso(n.at),
      });
    }
    const unsent = await unsentEmails(ws);
    if (unsent) {
      out.push({
        key: `email:${iso(unsent.at).slice(0, 10)}`,
        kind: "email", section: "settings",
        title: `${unsent.n} ${unsent.n === 1 ? "email wasn't" : "emails weren't"} sent`,
        sub: unsent.why === "limit" ? "Crumb reached the sending limit of your email service" : "Your email service refused them",
        href: "/settings",
        action: "Look",
        at: iso(unsent.at),
      });
    }
    const { paused } = readFixAuto(ws.fix, ws.githubDefaultRepo);
    if (paused) {
      out.push({
        key: `fix-paused:${paused.at}`,
        kind: "fix", section: "settings",
        title: "Auto-fix stopped itself",
        sub: paused.of === 1 ? "The last fix went wrong while it shipped" : `${paused.bad} of the last ${paused.of} fixes failed or were turned down`,
        href: "/automation/auto-fix",
        action: "Look",
        at: iso(paused.at),
      });
    }
    const n = unmatched[0]?.n ?? 0;
    if (n > 0) {
      out.push({
        key: `billing:stripe:${n}`,
        kind: "billing", section: "settings",
        title: `${n} Stripe ${n === 1 ? "customer isn't" : "customers aren't"} matched to an account`,
        sub: "Their ARR isn't counted yet",
        href: "/settings/integrations#stripe",
        action: "Match",
        at: iso(ws.billingStripeSyncedAt),
      });
    }
  }

  // Reported health information waits on a PHI reviewer.
  if (isPhiReviewer({ ...user, perms })) {
    const open = await db.select({ id: phiIncidents.id, shortId: phiIncidents.itemShortId, at: phiIncidents.createdAt, who: workspaceUsers.name })
      .from(phiIncidents)
      .leftJoin(workspaceUsers, eq(workspaceUsers.id, phiIncidents.reportedById))
      .where(and(eq(phiIncidents.workspaceId, ws.id), eq(phiIncidents.status, "open")))
      .orderBy(desc(phiIncidents.createdAt))
      .limit(MAX_PER_KIND);
    for (const p of open) {
      out.push({
        key: `phi:${p.id}`,
        kind: "phi", section: "inbox",
        title: `${p.shortId} was reported for health information`,
        sub: p.who ? `Quarantined · reported by ${p.who}` : "Quarantined",
        href: `/thread/${p.shortId}`,
        action: "Review",
        at: iso(p.at),
      });
    }
  }

  // Crumb Line chats the assistant handed to the team. Each one filed a
  // request, so the entry opens that request (the chat is in its Trail). It
  // stays until a teammate replies after the customer's last message. Safety
  // ones go first and to everyone who can act; the rest to admins and PMs.
  const lineRows = await db.select({
    id: conversations.id, reason: conversations.handoffReason, safety: conversations.safety,
    account: accounts.name, arrCents: accounts.arrCents, renewalDate: accounts.renewalDate, title: items.title, owned: sql<boolean>`${items.assigneeId} IS NOT NULL`,
    wroteAt: sql<Date>`coalesce(${conversations.lastCustomerAt}, ${conversations.createdAt})`, firstDueAt: items.replyDueAt, teamHours: queues.replyTargetHours,
    at: conversations.updatedAt, who: accountUsers.name, business: conversations.visitor, shortId: items.shortId,
  })
    .from(conversations)
    .innerJoin(items, eq(items.id, conversations.itemId))
    .innerJoin(accounts, eq(accounts.id, items.accountId))
    .leftJoin(queues, eq(queues.id, items.queueId))
    .leftJoin(accountUsers, eq(accountUsers.id, conversations.accountUserId))
    .where(and(
      eq(conversations.workspaceId, ws.id), eq(conversations.status, "human"),
      sql`not exists (select 1 from replies r where r.item_id = ${conversations.itemId} and r.workspace_user_id is not null and r.internal = false and r.created_at > coalesce(${conversations.lastCustomerAt}, ${conversations.createdAt}))`,
    ))
    .orderBy(desc(conversations.safety), desc(conversations.updatedAt))
    .limit(MAX_PER_KIND);
  for (const c of lineRows) {
    if (!c.safety && !lead) continue;
    const who = c.who && c.who !== "Visitor" ? c.who : (c.business as { name?: string } | null)?.name ?? "A customer";
    out.push({
      key: `line:${c.id}:${iso(c.at)}`,
      kind: "line", section: "inbox",
      title: c.safety ? `Safety: ${who} may need help now` : `${who} ${LINE_REASON[c.reason ?? "asked"] ?? "needs a person"}`,
      ...waitFacts(c),
      sub: `${c.title} · from the chat assistant`,
      href: `/thread/${c.shortId}`,
      action: c.safety ? "Open now" : "Reply",
      at: iso(c.at),
    });
  }

  // AI-written fixes (lib/fix): a pull request to review, or a request the AI
  // couldn't fix. The first leaves the list when the pull request closes the
  // issue, the second once someone takes the request. Only a request's newest
  // run counts.
  if (lead) {
    const fixes = await db.select({
      id: fixRuns.id, status: fixRuns.status, why: fixRuns.why, at: fixRuns.updatedAt, shortId: items.shortId, title: items.title,
    })
      .from(fixRuns)
      .innerJoin(items, eq(items.id, fixRuns.itemId))
      .where(and(
        eq(fixRuns.workspaceId, ws.id), notInArray(items.status, CLOSED), isNull(items.mergedIntoId),
        sql`${fixRuns.id} = (SELECT f.id FROM fix_runs f WHERE f.item_id = ${items.id} ORDER BY f.created_at DESC LIMIT 1)`,
        or(
          and(eq(fixRuns.status, "ready"), isNull(fixRuns.verdict), sql`NOT EXISTS (SELECT 1 FROM item_tickets t WHERE t.item_id = ${items.id} AND t.ticket_key = ${fixRuns.issueKey} AND t.status LIKE 'closed%')`),
          eq(fixRuns.status, "held"),
          and(eq(fixRuns.status, "people"), isNull(items.assigneeId)),
        ),
      ))
      .orderBy(desc(fixRuns.updatedAt))
      .limit(MAX_PER_KIND);
    for (const f of fixes) {
      const ready = f.status === "ready" || f.status === "held";
      out.push({
        key: `fix:${f.id}`,
        kind: "fix", section: "inbox",
        title: ready ? `A fix for ${f.shortId} ${f.status === "held" ? "is ready to read" : "is ready to review"}` : `${f.shortId} needs a person to fix it`,
        sub: ready ? f.title : `${f.title} · ${whyText(f.why)}`,
        ...(ready ? {} : { note: whyText(f.why) }),
        href: `/thread/${f.shortId}`,
        action: ready ? "Review" : "Open",
        at: iso(f.at),
      });
    }
  }

  // What the background reviewer proposes: a yes or a no each.
  if (lead) out.push(...(await loadProposals(ws.id, MAX_PER_KIND * 2)));

  return arrangeNeeds(out);
}

// Decisions of their own: a reply doesn't settle them.
const isCheck = (n: NeedsItem) => n.kind === "portal" || n.kind === "fix" || n.kind === "shipped";

/**
 * People who wait come first: safety alerts, then late answers. Among those,
 * and among the rest, customers who renew within 30 days go first, then the
 * answer that is due first. After them, what this person promised, then the
 * rest, newest first, and the reviewer's yes/no suggestions last.
 *
 * What one reply settles (the customer's message, a promise, a mention) is
 * listed once per request. Each approval, finished ticket, fix and suggestion
 * stays, and the page puts them on the request's one card (lib/needs-group.ts).
 */
export function arrangeNeeds(list: NeedsItem[], now = Date.now()): NeedsItem[] {
  const rank = (n: NeedsItem) =>
    n.proposal ? 9 : n.kind === "line" && n.action === "Open now" ? 0 : n.kind === "phi" ? 1 : n.kind === "line" || n.kind === "reply" ? 2 : n.kind === "promise" ? 2.5 : isCheck(n) ? 3 : 4;
  const best = new Map<string, NeedsItem>();
  for (const n of list) {
    const id = n.proposal || !n.href.startsWith("/thread/") ? n.key : isCheck(n) ? `${n.kind}:${n.href}` : n.href;
    const had = best.get(id);
    if (!had || rank(n) < rank(had)) best.set(id, n);
  }
  // Checks and mentions are one list, newest first.
  const place = (n: NeedsItem) => Math.min(rank(n), 3) + (n.proposal ? 1 : 0);
  const late = (n: NeedsItem) => n.due != null && n.due <= now;
  return [...best.values()].sort((a, b) =>
    place(a) - place(b) || (place(a) === 2 ? Number(late(b)) - Number(late(a)) || Number(b.soon ?? false) - Number(a.soon ?? false) || (a.due ?? Infinity) - (b.due ?? Infinity) || a.at.localeCompare(b.at) : b.at.localeCompare(a.at)));
}

/**
 * Open requests where the customer waits for an answer, and this person owns
 * the request or nobody does: the same rows as the inbox's "To answer"
 * view (inTab() in inbox/view-query.ts), so the menu and the page show one number.
 */
export async function countNeedsReply(workspaceId: string, userId: string): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(items).where(and(
    eq(items.workspaceId, workspaceId),
    loopOpenSql(items.status),
    notMergedSql(items.mergedIntoId),
    or(isNull(items.assigneeId), eq(items.assigneeId, userId)),
    sql`${lastTurnSideSql(items.id)} IS DISTINCT FROM 'vendor'`,
  ));
  return r?.n ?? 0;
}
