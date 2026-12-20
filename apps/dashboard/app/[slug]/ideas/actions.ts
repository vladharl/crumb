"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { originFromHeaders } from "@/lib/origin";
import { callerIpFromHeaders, checkRateLimitAsync } from "@/lib/rate-limit";
import { sendPortalSignIn } from "@/lib/email";
import { LINK_MINUTES, addComment, createPost, portalWorkspace, signInToken, toggleVote } from "@/lib/portal/server";
import { clearSession, viewer } from "./session";

export type FormResult = { ok: boolean; message: string } | null;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HOUR = 3600;

// "Sign in to vote": emails a link. Same answer for every valid address.
export async function requestSignIn(_prev: FormResult, form: FormData): Promise<FormResult> {
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const name = String(form.get("name") ?? "").trim().slice(0, 80);
  if (email.length > 254 || !EMAIL_RE.test(email)) return { ok: false, message: "Enter a valid email address." };
  const h = headers();
  const origin = originFromHeaders(h);
  const ws = await portalWorkspace(String(form.get("slug") ?? ""));
  const next = String(form.get("next") ?? "");
  const [byIp, byAddress] = await Promise.all([
    checkRateLimitAsync(`portal-signin:ip:${callerIpFromHeaders(h)}`, { capacity: 20, refillPerSec: 20 / HOUR }),
    checkRateLimitAsync(`portal-signin:to:${email}`, { capacity: 5, refillPerSec: 5 / HOUR }),
  ]);
  if (ws && origin && byIp.ok && byAddress.ok) {
    const back = next.startsWith(`/${ws.slug}/ideas`) ? next : `/${ws.slug}/ideas`;
    const link = `${origin}/${ws.slug}/ideas/auth?t=${encodeURIComponent(signInToken(ws, email, name))}&next=${encodeURIComponent(back)}`;
    void sendPortalSignIn({ to: email, workspaceName: ws.name, link, ttlMinutes: LINK_MINUTES, accent: ws.accent }).catch(() => {});
  }
  return { ok: true, message: "Check your inbox for a sign-in link." };
}

export async function postIdea(_prev: FormResult, form: FormData): Promise<FormResult> {
  const slug = String(form.get("slug") ?? "");
  const ws = await portalWorkspace(slug);
  if (!ws) return { ok: false, message: "This page is closed." };
  const me = await viewer(ws);
  if (!me) return { ok: false, message: "Sign in to post." };
  const rl = await checkRateLimitAsync(`portal-post:${me.id}`, { capacity: 5, refillPerSec: 5 / HOUR });
  if (!rl.ok) return { ok: false, message: "You've posted a lot in the last hour. Try again later." };
  const r = await createPost(ws, me.id, {
    title: String(form.get("title") ?? ""),
    body: String(form.get("body") ?? ""),
    boardId: String(form.get("board") ?? "") || null,
  });
  if (!r.ok) return { ok: false, message: r.error };
  revalidatePath(`/${slug}/ideas`);
  return {
    ok: true,
    message: r.held ? "Thanks. Your idea shows here once the team has looked at it." : "Posted. Thanks for the idea.",
  };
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
  if (!ws) return { ok: false, message: "This page is closed." };
  const me = await viewer(ws);
  if (!me) return { ok: false, message: "Sign in to comment." };
  const rl = await checkRateLimitAsync(`portal-comment:${me.id}`, { capacity: 20, refillPerSec: 20 / HOUR });
  if (!rl.ok) return { ok: false, message: "Too many comments in the last hour. Try again later." };
  const r = await addComment(ws, me.id, String(form.get("item") ?? ""), String(form.get("body") ?? ""));
  if (!r.ok) return { ok: false, message: r.error };
  revalidatePath(`/${slug}/ideas/${String(form.get("shortId") ?? "")}`);
  return { ok: true, message: r.held ? "Thanks. The team will look at your comment first." : "" };
}

export async function signOut(slug: string): Promise<void> {
  const ws = await portalWorkspace(slug);
  if (ws) clearSession(ws);
  revalidatePath(`/${slug}/ideas`);
}
