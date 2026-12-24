"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { publicContext } from "@/lib/public-base";
import { callerIpFromHeaders, checkRateLimitAsync } from "@/lib/rate-limit";
import { sendPortalSignIn } from "@/lib/email";
import { LINK_MINUTES, addComment, createPost, portalWorkspace, signInToken, toggleVote } from "@/lib/portal/server";
import { clearSession, viewer } from "./session";
import { cleanLocale } from "@/lib/i18n/locales";
import { publicStrings, type PublicStrings } from "@/lib/i18n/public";
import { requestLocale } from "@/lib/i18n/server";
import { isDemo } from "@/lib/demo";

export type FormResult = { ok: boolean; message: string } | null;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HOUR = 3600;

// The form's language: the page's (a hidden field), else the request's.
const strings = async (form: FormData, wsDefault?: string | null) =>
  publicStrings(cleanLocale(form.get("locale")) ?? await requestLocale(wsDefault));

// lib/portal/server answers in English; these read in the visitor's language.
const SERVER_ERRORS: Record<string, keyof PublicStrings> = {
  "Sign in again to post.": "signInAgain",
  "Posting is turned off for this account.": "postingOff",
  "Give your idea a title.": "giveTitle",
  "This idea isn't on the portal anymore.": "ideaGone",
  "Comments are closed on this idea.": "ideaCommentsClosed",
  "Commenting is turned off for this account.": "commentingOff",
  "Write a comment first.": "writeComment",
};
const serverError = (t: PublicStrings, msg: string) => {
  const k = SERVER_ERRORS[msg];
  return k ? (t[k] as string) : msg;
};

// "Sign in to vote": emails a link. Same answer for every valid address.
export async function requestSignIn(_prev: FormResult, form: FormData): Promise<FormResult> {
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const name = String(form.get("name") ?? "").trim().slice(0, 80);
  const locale = cleanLocale(form.get("locale")) ?? await requestLocale(null);
  const t = publicStrings(locale);
  if (email.length > 254 || !EMAIL_RE.test(email)) return { ok: false, message: t.invalidEmail };
  const h = await headers();
  const ws = await portalWorkspace(String(form.get("slug") ?? ""));
  // The public demo keeps nobody's email and mails no one.
  if (ws && isDemo(ws)) return { ok: false, message: t.demoNoSignIn };
  const { origin, base } = await publicContext(ws?.slug ?? "");
  const next = String(form.get("next") ?? "");
  const [byIp, byAddress] = await Promise.all([
    checkRateLimitAsync(`portal-signin:ip:${callerIpFromHeaders(h)}`, { capacity: 20, refillPerSec: 20 / HOUR }),
    checkRateLimitAsync(`portal-signin:to:${email}`, { capacity: 5, refillPerSec: 5 / HOUR }),
  ]);
  if (ws && origin && byIp.ok && byAddress.ok) {
    const back = next.startsWith(`${base}/ideas`) ? next : `${base}/ideas`;
    const link = `${origin}${base}/ideas/auth?t=${encodeURIComponent(signInToken(ws, email, name))}&next=${encodeURIComponent(back)}`;
    void sendPortalSignIn({ to: email, workspaceName: ws.name, link, ttlMinutes: LINK_MINUTES, accent: ws.accent, locale }).catch(() => {});
  }
  return { ok: true, message: t.checkInboxSignIn };
}

export async function postIdea(_prev: FormResult, form: FormData): Promise<FormResult> {
  const slug = String(form.get("slug") ?? "");
  const ws = await portalWorkspace(slug);
  const t = await strings(form, ws?.locale);
  if (!ws) return { ok: false, message: t.pageClosed };
  const me = await viewer(ws);
  if (!me) return { ok: false, message: t.signInToPost };
  const rl = await checkRateLimitAsync(`portal-post:${me.id}`, { capacity: 5, refillPerSec: 5 / HOUR });
  if (!rl.ok) return { ok: false, message: t.postedTooMuch };
  const r = await createPost(ws, me.id, {
    title: String(form.get("title") ?? ""),
    body: String(form.get("body") ?? ""),
    boardId: String(form.get("board") ?? "") || null,
  });
  if (!r.ok) return { ok: false, message: serverError(t, r.error) };
  revalidatePath(`/${slug}/ideas`);
  return { ok: true, message: r.held ? t.postHeld : t.posted };
}

export async function vote(slug: string, itemId: string): Promise<{ voted: boolean; votes: number } | { error: "signin" | "gone" }> {
  const ws = await portalWorkspace(slug);
  if (!ws) return { error: "gone" };
  const me = await viewer(ws);
  if (!me || me.blocked) return { error: "signin" };
  const rl = await checkRateLimitAsync(`portal-vote:${me.id}`, { capacity: 60, refillPerSec: 60 / HOUR });
  if (!rl.ok) return { error: "gone" };
  const r = await toggleVote(ws, me.id, itemId);
  return r ?? { error: "gone" };
}

export async function comment(_prev: FormResult, form: FormData): Promise<FormResult> {
  const slug = String(form.get("slug") ?? "");
  const ws = await portalWorkspace(slug);
  const t = await strings(form, ws?.locale);
  if (!ws) return { ok: false, message: t.pageClosed };
  const me = await viewer(ws);
  if (!me) return { ok: false, message: t.signInToComment };
  const rl = await checkRateLimitAsync(`portal-comment:${me.id}`, { capacity: 20, refillPerSec: 20 / HOUR });
  if (!rl.ok) return { ok: false, message: t.tooManyComments };
  const r = await addComment(ws, me.id, String(form.get("item") ?? ""), String(form.get("body") ?? ""));
  if (!r.ok) return { ok: false, message: serverError(t, r.error) };
  revalidatePath(`/${slug}/ideas/${String(form.get("shortId") ?? "")}`);
  return { ok: true, message: r.held ? t.commentHeld : "" };
}

export async function signOut(slug: string): Promise<void> {
  const ws = await portalWorkspace(slug);
  if (ws) await clearSession(ws);
  revalidatePath(`/${slug}/ideas`);
}
