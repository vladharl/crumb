import "server-only";
import { cookies, headers } from "next/headers";
import { acceptLanguageTags, cleanLocale, pickLocale, type Locale } from "./locales";

// The cookie the public pages' language menu sets (a year, this site only).
export const LANG_COOKIE = "crumb_lang";

// Which language a public page speaks to this visitor: the one they picked in
// the page's menu, else their browser's first language we have, else the
// workspace's default for customers.
export async function requestLocale(workspaceDefault: string | null | undefined): Promise<Locale> {
  const picked = cleanLocale((await cookies()).get(LANG_COOKIE)?.value);
  if (picked) return picked;
  return pickLocale(acceptLanguageTags((await headers()).get("accept-language")), cleanLocale(workspaceDefault) ?? "en");
}

// The language the visitor picked in the page's menu, or null. Only this
// counts as their choice: a browser language is a guess.
export function pickedLocaleFrom(req: Request): Locale | null {
  const jar = req.headers.get("cookie") ?? "";
  const m = jar.match(new RegExp(`(?:^|;\\s*)${LANG_COOKIE}=([^;]+)`));
  return cleanLocale(m ? decodeURIComponent(m[1]!) : null);
}

// The same as requestLocale, from a bare Request (route handlers that build their own page).
export function requestLocaleFrom(req: Request, workspaceDefault: string | null | undefined): Locale {
  const picked = pickedLocaleFrom(req);
  if (picked) return picked;
  return pickLocale(acceptLanguageTags(req.headers.get("accept-language")), cleanLocale(workspaceDefault) ?? "en");
}
