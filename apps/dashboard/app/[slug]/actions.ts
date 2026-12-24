"use server";

import { cookies, headers } from "next/headers";
import { originFromHeaders } from "@/lib/origin";
import { requestPublicFollow } from "@/lib/public-follows";
import { callerIpFromHeaders } from "@/lib/rate-limit";
import { cleanLocale, type Locale } from "@/lib/i18n/locales";
import { publicStrings } from "@/lib/i18n/public";
import { LANG_COOKIE, requestLocale } from "@/lib/i18n/server";

export type FollowState = { ok: boolean; message: string } | null;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// The public pages' Follow and "Email me updates" forms. Any valid address
// gets the same answer, whether it's new, already following or rate limited,
// and the work runs after the reply so the timing doesn't tell either.
export async function followPublic(_prev: FollowState, form: FormData): Promise<FollowState> {
  const locale: Locale = cleanLocale(form.get("locale")) ?? await requestLocale(null);
  const t = publicStrings(locale);
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  if (email.length > 254 || !EMAIL_RE.test(email)) return { ok: false, message: t.invalidEmail };
  const h = await headers();
  void requestPublicFollow({
    slug: String(form.get("slug") ?? ""),
    initiativeId: String(form.get("initiative") ?? "") || null,
    email,
    locale,
    ip: callerIpFromHeaders(h),
    origin: originFromHeaders(h),
  });
  return { ok: true, message: t.checkInboxConfirm };
}

// The language menu on the public pages: remembered for a year, on this site.
export async function setPublicLanguage(value: string): Promise<void> {
  const locale = cleanLocale(value);
  if (!locale) return;
  (await cookies()).set(LANG_COOKIE, locale, { path: "/", maxAge: 365 * 24 * 3600, sameSite: "lax", httpOnly: true, secure: process.env.NODE_ENV === "production" });
}
