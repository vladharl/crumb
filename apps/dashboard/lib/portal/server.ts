import "server-only";
import { cleanLocale } from "@/lib/i18n/locales";
import { createHmac, timingSafeEqual } from "node:crypto";
import { and, asc, desc, eq, gte, inArray, isNull, ne, sql, type SQL } from "drizzle-orm";
import {
  db, accounts, accountUsers, items, portalVotes, productAreas, replies, workspaceUsers, workspaces,
  type Workspace,
} from "@crumb/db";
import { composeItem } from "@/lib/compose";
import { readPortal, type Portal, type PortalSort } from "./config";
import { FLAG_AT, moderate } from "./moderation";
import { titleCase } from "@/lib/feedback/decision";
import { log } from "@/lib/log";
import { privacyFields, redactFor } from "@/lib/privacy/policy";
import { keepOriginals } from "@/lib/privacy/vault";

// The public idea portal (/<slug>/ideas): posts are requests (items) with a
// portal_state, votes are portal_votes rows, comments are public replies.
// Nothing here may select an account name, ARR or internal notes: every row
// these functions return can reach the public page.

export { PORTAL_SOURCE } from "@/lib/feedback/source";
import { PORTAL_SOURCE } from "@/lib/feedback/source";
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DAY = 86400;

export type PortalWs = Pick<Workspace, "id" | "slug" | "name" | "accent" | "planId" | "subscriptionStatus" | "trialEndsAt" | "signingSecret" | "locale"> & {
  portal: Portal;
};

// The workspace behind /<slug>/ideas, only while its public pages and its
// portal are both on.
export async function portalWorkspace(slug: string): Promise<PortalWs | null> {
  if (!SLUG_RE.test(slug)) return null;
  const [ws] = await db
    .select({
      id: workspaces.id, slug: workspaces.slug, name: workspaces.name, accent: workspaces.accent,
      planId: workspaces.planId, subscriptionStatus: workspaces.subscriptionStatus, trialEndsAt: workspaces.trialEndsAt,
      signingSecret: workspaces.signingSecret, portal: workspaces.portal, locale: workspaces.locale,
    })
    .from(workspaces)
    .where(and(eq(workspaces.slug, slug), eq(workspaces.publicPagesEnabled, true)))
    .limit(1);
  if (!ws) return null;
  const portal = readPortal(ws.portal);
  return portal.enabled ? { ...ws, portal } : null;
}

// ─── Sign-in ─────────────────────────────────────────────────
// Stateless: an HMAC under the workspace signing secret, like the reply
// addresses (lib/reply-token). Rotating the secret signs everyone out.

const mac = (secret: string, payload: string) => createHmac("sha256", secret).update(payload).digest("base64url");
function sameMac(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const PORTAL_COOKIE = "crumb_portal";
export const SESSION_DAYS = 30;
export const LINK_MINUTES = 30;

// The emailed sign-in link's token: email, name and expiry, signed.
export function signInToken(ws: Pick<PortalWs, "id" | "signingSecret">, email: string, name: string, nowMs = Date.now()): string {
  const exp = Math.floor(nowMs / 1000) + LINK_MINUTES * 60;
  const body = Buffer.from(JSON.stringify({ e: email, n: name, x: exp })).toString("base64url");
  return `${body}.${mac(ws.signingSecret, `portal-link:${ws.id}:${body}`)}`;
}

export function readSignInToken(ws: Pick<PortalWs, "id" | "signingSecret">, token: string, nowMs = Date.now()): { email: string; name: string } | null {
  const [body, sig] = token.split(".");
  if (!body || !sig || !sameMac(sig, mac(ws.signingSecret, `portal-link:${ws.id}:${body}`))) return null;
  try {
    const v = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { e?: string; n?: string; x?: number };
    if (typeof v.e !== "string" || typeof v.x !== "number" || v.x * 1000 < nowMs) return null;
    return { email: v.e, name: typeof v.n === "string" ? v.n : "" };
  } catch {
    return null;
  }
}

// The session cookie's value: the person's account_users id and an expiry.
export function sessionValue(ws: Pick<PortalWs, "id" | "signingSecret">, accountUserId: string, nowMs = Date.now()): string {
  const exp = Math.floor(nowMs / 1000) + SESSION_DAYS * DAY;
  const body = `${accountUserId}.${exp}`;
  return `${body}.${mac(ws.signingSecret, `portal-session:${ws.id}:${body}`)}`;
}

export function readSessionValue(ws: Pick<PortalWs, "id" | "signingSecret">, value: string | undefined, nowMs = Date.now()): string | null {
  if (!value) return null;
  const parts = value.split(".");
  if (parts.length !== 3) return null;
  const [id, exp, sig] = parts as [string, string, string];
  if (!sameMac(sig, mac(ws.signingSecret, `portal-session:${ws.id}:${id}.${exp}`))) return null;
  if (Number(exp) * 1000 < nowMs) return null;
  return id;
}

// GitHub sign-in's OAuth state: slug, next page, a browser nonce (also in a
// short cookie, so a link started in one browser can't finish in another) and
// an expiry, signed under the workspace secret.
export function githubState(ws: Pick<PortalWs, "id" | "slug" | "signingSecret">, next: string, nonce: string, nowMs = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ s: ws.slug, n: next, c: nonce, x: Math.floor(nowMs / 1000) + 600 })).toString("base64url");
  return `${body}.${mac(ws.signingSecret, `portal-gh:${ws.id}:${body}`)}`;
}

// The slug a state names, read before the signature can be checked.
export function githubStateSlug(state: string): string | null {
  try {
    const v = JSON.parse(Buffer.from(state.split(".")[0] ?? "", "base64url").toString("utf8")) as { s?: unknown };
    return typeof v.s === "string" ? v.s : null;
  } catch { return null; }
}

export function readGithubState(ws: Pick<PortalWs, "id" | "signingSecret">, state: string, nonce: string | undefined, nowMs = Date.now()): { next: string } | null {
  const [body, sig] = state.split(".");
  if (!body || !sig || !nonce || !sameMac(sig, mac(ws.signingSecret, `portal-gh:${ws.id}:${body}`))) return null;
  try {
    const v = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { n?: string; c?: string; x?: number };
    if (v.c !== nonce || typeof v.x !== "number" || v.x * 1000 < nowMs) return null;
    return { next: typeof v.n === "string" ? v.n : "" };
  } catch { return null; }
}

export type PortalUser = { id: string; name: string; blocked: boolean };

export async function portalUser(ws: Pick<PortalWs, "id">, accountUserId: string | null): Promise<PortalUser | null> {
  if (!accountUserId) return null;
  const [u] = await db
    .select({ id: accountUsers.id, name: accountUsers.name, blockedAt: accountUsers.blockedAt })
    .from(accountUsers)
    .where(and(eq(accountUsers.id, accountUserId), eq(accountUsers.workspaceId, ws.id)))
    .limit(1);
  return u ? { id: u.id, name: u.name, blocked: !!u.blockedAt } : null;
}

// Free mail domains: their people go to one "Community" account instead of an
// account named after the mail provider.
const FREE_MAIL = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "ymail.com",
  "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "pm.me", "gmx.com", "gmx.de",
  "mail.com", "zoho.com", "yandex.com", "yandex.ru", "qq.com", "163.com", "fastmail.com", "hey.com", "tutanota.com",
]);
export const COMMUNITY_ACCOUNT = "Community";

// Who an email belongs to: the existing person, else the account their
// colleagues (same domain) are in, else a new account named for the domain.
// A free mail address joins "Community".
export async function accountNameForEmail(workspaceId: string, email: string): Promise<string> {
  const domain = email.split("@")[1]?.toLowerCase() ?? "";
  if (!domain || FREE_MAIL.has(domain)) return COMMUNITY_ACCOUNT;
  const [colleague] = await db
    .select({ name: accounts.name })
    .from(accountUsers)
    .innerJoin(accounts, eq(accounts.id, accountUsers.accountId))
    .where(and(eq(accountUsers.workspaceId, workspaceId), sql`lower(split_part(${accountUsers.email}, '@', 2)) = ${domain}`))
    .orderBy(asc(accountUsers.createdAt))
    .limit(1);
  return colleague?.name ?? titleCase(domain.split(".")[0] ?? domain);
}

// accountName: the account a verified JWT names; otherwise worked out from the
// address.
// `locale` is the page's language: kept as theirs when none is on file yet.
// `claimed` (the vendor's token said so) always wins.
export async function upsertPortalUser(ws: Pick<PortalWs, "id">, email: string, name: string, accountName?: string, lang: { locale?: string | null; claimed?: boolean } = {}): Promise<string> {
  const addr = email.trim().toLowerCase();
  const locale = cleanLocale(lang.locale);
  const [existing] = await db
    .select({ id: accountUsers.id, name: accountUsers.name, locale: accountUsers.locale })
    .from(accountUsers)
    .where(and(eq(accountUsers.workspaceId, ws.id), eq(accountUsers.email, addr)))
    .limit(1);
  if (existing) {
    // A name typed now replaces the address-derived default.
    if (name && existing.name === addr.split("@")[0]) {
      await db.update(accountUsers).set({ name: name.slice(0, 80) }).where(eq(accountUsers.id, existing.id));
    }
    if (locale && locale !== existing.locale && (lang.claimed || !existing.locale)) {
      await db.update(accountUsers).set({ locale }).where(eq(accountUsers.id, existing.id));
    }
    return existing.id;
  }
  const account_ = accountName?.trim() || await accountNameForEmail(ws.id, addr);
  let [account] = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.workspaceId, ws.id), sql`lower(${accounts.name}) = lower(${account_})`))
    .orderBy(asc(accounts.createdAt))
    .limit(1);
  if (!account) [account] = await db.insert(accounts).values({ workspaceId: ws.id, name: account_ }).returning({ id: accounts.id });
  const shown = (name || addr.split("@")[0]!).slice(0, 80);
  const initials = shown.split(/\s+/).filter(Boolean).slice(0, 2).map(s => s[0]!.toUpperCase()).join("") || "?";
  const [created] = await db
    .insert(accountUsers)
    .values({ workspaceId: ws.id, accountId: account!.id, email: addr, name: shown, initials: initials.slice(0, 4), locale })
    .onConflictDoNothing()
    .returning({ id: accountUsers.id });
  if (created) return created.id;
  const [winner] = await db.select({ id: accountUsers.id }).from(accountUsers)
    .where(and(eq(accountUsers.workspaceId, ws.id), eq(accountUsers.email, addr))).limit(1);
  return winner!.id;
}

// ─── Boards ──────────────────────────────────────────────────

export type Board = { id: string; name: string };

// The themes an admin offered as boards, in product map order. Removed themes
// drop out on their own.
export async function portalBoards(ws: Pick<PortalWs, "id" | "portal">): Promise<Board[]> {
  if (ws.portal.boards.length === 0) return [];
  return db
    .select({ id: productAreas.id, name: productAreas.name })
    .from(productAreas)
    .where(and(eq(productAreas.workspaceId, ws.id), isNull(productAreas.parentId), inArray(productAreas.id, ws.portal.boards)))
    .orderBy(asc(productAreas.position), asc(productAreas.name));
}

// The private board for the viewer's own account, when an admin gave that
// account one. Its posts show only to people at the same account.
export const TEAM_BOARD = "team";
export const TEAM_BOARD_NAME = "Your team (private)";
export async function teamBoardAccount(ws: Pick<PortalWs, "id" | "portal">, viewerId: string | null): Promise<string | null> {
  if (!viewerId || ws.portal.privateAccounts.length === 0) return null;
  const [u] = await db.select({ accountId: accountUsers.accountId }).from(accountUsers)
    .where(and(eq(accountUsers.id, viewerId), eq(accountUsers.workspaceId, ws.id))).limit(1);
  return u && ws.portal.privateAccounts.includes(u.accountId) ? u.accountId : null;
}

// A private post shows only to people at the account it came from.
function visibleTo(viewerId: string | null): SQL {
  return viewerId
    ? sql`(NOT ${items.portalPrivate} OR ${items.accountId} = (SELECT au.account_id FROM account_users au WHERE au.id = ${viewerId}))`
    : sql`NOT ${items.portalPrivate}`;
}

// A board holds posts filed on its theme or on any area below it.
function onBoardSql(boardId: string): SQL {
  return sql`${items.productAreaId} IN (
    WITH RECURSIVE tree AS (
      SELECT id FROM product_areas WHERE id = ${boardId}
      UNION ALL SELECT pa.id FROM product_areas pa JOIN tree ON pa.parent_id = tree.id
    ) SELECT id FROM tree)`;
}

// ─── Posts ───────────────────────────────────────────────────

export type PortalPost = {
  id: string;
  shortId: string;
  title: string;
  body: string;
  status: string;
  createdAt: Date;
  author: string;
  votes: number;
  comments: number;
  voted: boolean;
  locked: boolean;
  boardId: string | null;
  private: boolean;
};

const voteCount = sql<number>`(SELECT COUNT(*)::int FROM portal_votes v WHERE v.item_id = ${items.id})`;
// The seed reply (the poster's own body, written by createItem) isn't a comment.
const commentCount = sql<number>`(SELECT COUNT(*)::int FROM replies r WHERE r.item_id = ${items.id} AND NOT r.internal
  AND NOT (r.account_user_id = ${items.submitterId} AND r.body = ${items.body}))`;
// Votes in the last 14 days, the trending sort's weight.
const recentVotes = sql<number>`(SELECT COUNT(*)::int FROM portal_votes v WHERE v.item_id = ${items.id} AND v.created_at > now() - interval '14 days')`;

function postColumns(viewerId: string | null) {
  return {
    id: items.id, shortId: items.shortId, title: items.title, body: items.body, status: items.status,
    createdAt: items.createdAt, author: accountUsers.name, votes: voteCount, comments: commentCount,
    voted: viewerId
      ? sql<boolean>`EXISTS (SELECT 1 FROM portal_votes v WHERE v.item_id = ${items.id} AND v.account_user_id = ${viewerId})`
      : sql<boolean>`false`,
    locked: items.portalLocked, boardId: items.productAreaId, private: items.portalPrivate,
  };
}

export async function listPosts(ws: Pick<PortalWs, "id">, opts: {
  viewerId: string | null; board?: string | null; sort: PortalSort; q?: string; limit?: number;
}): Promise<PortalPost[]> {
  const where: SQL[] = [eq(items.workspaceId, ws.id), eq(items.portalState, "public"), isNull(items.mergedIntoId), visibleTo(opts.viewerId)];
  if (opts.board === TEAM_BOARD) where.push(eq(items.portalPrivate, true));
  else if (opts.board) where.push(onBoardSql(opts.board));
  const q = opts.q?.trim();
  if (q) where.push(sql`(${items.title} ILIKE ${`%${q.replace(/[%_\\]/g, "\\$&")}%`} OR ${items.body} ILIKE ${`%${q.replace(/[%_\\]/g, "\\$&")}%`})`);
  const order = opts.sort === "new"
    ? [desc(items.createdAt)]
    : opts.sort === "trending" ? [desc(recentVotes), desc(voteCount), desc(items.createdAt)] : [desc(voteCount), desc(items.createdAt)];
  const rows = await db
    .select(postColumns(opts.viewerId))
    .from(items)
    .innerJoin(accountUsers, eq(accountUsers.id, items.submitterId))
    .where(and(...where))
    .orderBy(...order)
    .limit(opts.limit ?? 100);
  return rows.map(r => ({ ...r, voted: !!r.voted }));
}

export async function getPost(ws: Pick<PortalWs, "id">, shortId: string, viewerId: string | null): Promise<PortalPost | null> {
  if (!/^FB-\d{1,9}$/.test(shortId)) return null;
  const [row] = await db
    .select(postColumns(viewerId))
    .from(items)
    .innerJoin(accountUsers, eq(accountUsers.id, items.submitterId))
    .where(and(eq(items.workspaceId, ws.id), eq(items.shortId, shortId), eq(items.portalState, "public"), visibleTo(viewerId)))
    .limit(1);
  return row ? { ...row, voted: !!row.voted } : null;
}

export type PortalComment = { id: string; body: string; createdAt: Date; author: string; team: boolean };

// Public replies, oldest first. A teammate shows by name with the workspace's
// badge; a customer by their own name. Never internal notes.
export async function postComments(post: { id: string; body: string }): Promise<PortalComment[]> {
  const itemId = post.id;
  const rows = await db
    .select({
      id: replies.id, body: replies.body, createdAt: replies.createdAt,
      teammate: workspaceUsers.name, customer: accountUsers.name,
    })
    .from(replies)
    .leftJoin(workspaceUsers, eq(workspaceUsers.id, replies.workspaceUserId))
    .leftJoin(accountUsers, eq(accountUsers.id, replies.accountUserId))
    .where(and(eq(replies.itemId, itemId), eq(replies.internal, false)))
    .orderBy(asc(replies.createdAt));
  return rows
    // The seed reply createItem writes repeats the post's own body.
    .filter((r, i) => !(i === 0 && !r.teammate && r.body === post.body))
    .map(r => ({ id: r.id, body: r.body, createdAt: r.createdAt, author: r.teammate ?? r.customer ?? "Someone", team: !!r.teammate }));
}

// ─── Writes ──────────────────────────────────────────────────

export type PostResult = { ok: true; shortId: string; held: boolean } | { ok: false; error: string };

export async function createPost(ws: PortalWs, userId: string, input: { title: string; body: string; boardId: string | null }): Promise<PostResult> {
  const [user] = await db
    .select({ email: accountUsers.email, name: accountUsers.name, blockedAt: accountUsers.blockedAt, accountId: accountUsers.accountId, accountName: accounts.name, createdAt: accountUsers.createdAt })
    .from(accountUsers)
    .innerJoin(accounts, eq(accounts.id, accountUsers.accountId))
    .where(and(eq(accountUsers.id, userId), eq(accountUsers.workspaceId, ws.id)))
    .limit(1);
  if (!user) return { ok: false, error: "Sign in again to post." };
  if (user.blockedAt) return { ok: false, error: "Posting is turned off for this account." };

  const title = input.title.trim().slice(0, 160);
  const body = input.body.trim().slice(0, 5000);
  if (title.length < 3) return { ok: false, error: "Give your idea a title." };

  const [recent] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(items)
    .where(and(eq(items.workspaceId, ws.id), eq(items.submitterId, userId), eq(items.source, PORTAL_SOURCE), gte(items.createdAt, new Date(Date.now() - 3600_000))));
  const mod = moderate({ title, body, recentByAuthor: recent?.n ?? 0, newAuthor: Date.now() - user.createdAt.getTime() < DAY * 1000 });
  const held = ws.portal.approval === "all" || mod.score >= FLAG_AT;

  const boards = await portalBoards(ws);
  const boardId = input.boardId && boards.some(b => b.id === input.boardId) ? input.boardId : null;
  // Only an account an admin listed can post to its private board.
  const isPrivate = input.boardId === TEAM_BOARD && ws.portal.privateAccounts.includes(user.accountId);

  const r = await composeItem({
    workspaceId: ws.id, workspace: ws,
    accountName: user.accountName, submitterEmail: user.email, submitterName: user.name,
    type: "idea", title: mod.title, body: mod.body, source: PORTAL_SOURCE,
  });
  if (!r.ok) return { ok: false, error: r.error };
  await db.update(items).set({
    portalState: held ? "pending" : "public",
    portalFlags: mod.flags.length ? mod.flags : null,
    portalPrivate: isPrivate,
    ...(isPrivate ? { accountId: user.accountId } : {}),
    ...(boardId ? { productAreaId: boardId, productAreaSource: "human" } : {}),
  }).where(eq(items.id, r.itemId));
  // The poster's own vote, as on every portal.
  await db.insert(portalVotes).values({ workspaceId: ws.id, itemId: r.itemId, accountUserId: userId }).onConflictDoNothing();
  return { ok: true, shortId: r.shortId, held };
}

export async function toggleVote(ws: Pick<PortalWs, "id">, userId: string, itemId: string): Promise<{ voted: boolean; votes: number } | null> {
  const [post] = await db.select({ id: items.id }).from(items)
    .where(and(eq(items.id, itemId), eq(items.workspaceId, ws.id), eq(items.portalState, "public"), visibleTo(userId))).limit(1);
  if (!post) return null;
  const removed = await db.delete(portalVotes)
    .where(and(eq(portalVotes.itemId, itemId), eq(portalVotes.accountUserId, userId)))
    .returning({ id: portalVotes.id });
  if (removed.length === 0) {
    await db.insert(portalVotes).values({ workspaceId: ws.id, itemId, accountUserId: userId }).onConflictDoNothing();
  }
  const [c] = await db.select({ n: sql<number>`count(*)::int` }).from(portalVotes).where(eq(portalVotes.itemId, itemId));
  return { voted: removed.length === 0, votes: c?.n ?? 0 };
}

export async function addComment(ws: Pick<PortalWs, "id">, userId: string, itemId: string, text: string): Promise<{ ok: true; held: boolean } | { ok: false; error: string }> {
  const [post] = await db.select({ id: items.id, locked: items.portalLocked }).from(items)
    .where(and(eq(items.id, itemId), eq(items.workspaceId, ws.id), eq(items.portalState, "public"), visibleTo(userId))).limit(1);
  if (!post) return { ok: false, error: "This idea isn't on the portal anymore." };
  if (post.locked) return { ok: false, error: "Comments are closed on this idea." };
  const [user] = await db.select({ blockedAt: accountUsers.blockedAt }).from(accountUsers)
    .where(and(eq(accountUsers.id, userId), eq(accountUsers.workspaceId, ws.id))).limit(1);
  if (!user || user.blockedAt) return { ok: false, error: "Commenting is turned off for this account." };
  const typed = text.trim().slice(0, 3000);
  if (!typed) return { ok: false, error: "Write a comment first." };
  // Redacted like any customer text, before moderation and before it is shown.
  const body = redactFor(await privacyFields(ws.id), typed);
  const mod = moderate({ title: body.slice(0, 80), body });
  // A flagged comment is kept as an internal note for the team, never shown.
  const held = mod.score >= FLAG_AT;
  const [created] = await db.insert(replies).values({
    itemId, accountUserId: userId, internal: held,
    body: held ? `Held portal comment (${mod.flags.join(", ")}): ${mod.body}` : mod.body,
  }).returning({ id: replies.id });
  if (created) await keepOriginals(ws.id, { itemId, replyId: created.id }, [["reply", typed, body]]);
  await db.update(items).set({ updatedAt: new Date() }).where(eq(items.id, itemId));
  return { ok: true, held };
}

// ─── Team side ───────────────────────────────────────────────

export type QueueRow = { id: string; shortId: string; title: string; body: string; author: string; flags: string[]; createdAt: Date };

// Posts that wait for a teammate, oldest first.
export async function approvalQueue(workspaceId: string): Promise<QueueRow[]> {
  const rows = await db
    .select({
      id: items.id, shortId: items.shortId, title: items.title, body: items.body,
      author: accountUsers.name, flags: items.portalFlags, createdAt: items.createdAt,
    })
    .from(items)
    .innerJoin(accountUsers, eq(accountUsers.id, items.submitterId))
    .where(and(eq(items.workspaceId, workspaceId), eq(items.portalState, "pending")))
    .orderBy(asc(items.createdAt))
    .limit(200);
  return rows.map(r => ({ ...r, flags: r.flags ?? [] }));
}

export type Moderation = "approve" | "reject" | "lock" | "unlock" | "hide";

export async function moderatePost(workspaceId: string, itemId: string, action: Moderation): Promise<boolean> {
  const patch =
    action === "approve" ? { portalState: "public" } :
    action === "reject" || action === "hide" ? { portalState: "rejected" } :
    { portalLocked: action === "lock" };
  const done = await db.update(items).set(patch)
    .where(and(eq(items.id, itemId), eq(items.workspaceId, workspaceId), ne(items.portalState, "")))
    .returning({ id: items.id });
  if (done.length) log.info("portal.moderate", { itemId, action });
  return done.length > 0;
}

// Vote stats for a request's thread: voters and their accounts. Team-only.
export async function voteSummary(itemId: string): Promise<{ votes: number; accounts: number }> {
  const [r] = await db
    .select({
      votes: sql<number>`count(*)::int`,
      accounts: sql<number>`count(DISTINCT ${accountUsers.accountId})::int`,
    })
    .from(portalVotes)
    .innerJoin(accountUsers, eq(accountUsers.id, portalVotes.accountUserId))
    .where(eq(portalVotes.itemId, itemId));
  return { votes: r?.votes ?? 0, accounts: r?.accounts ?? 0 };
}
