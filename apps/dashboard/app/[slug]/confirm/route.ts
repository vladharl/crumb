import { confirmPublicFollow, followFromConfirmToken, type FollowTarget } from "@/lib/public-follows";
import { cleanLocale } from "@/lib/i18n/locales";
import { publicStrings, type PublicStrings } from "@/lib/i18n/public";
import { requestLocaleFrom } from "@/lib/i18n/server";
import { followPage, invalidLink } from "../follow-page";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const what = (t: PublicStrings, f: FollowTarget) =>
  f.initiativeName ? t.followWhatInitiative(f.initiativeName, f.ws.name) : t.followWhatAll(f.ws.name);

const target = (req: Request) => followFromConfirmToken(new URL(req.url).searchParams.get("t") ?? "");

// The language they followed in, else this browser's.
const localeOf = (req: Request, f: FollowTarget | null) =>
  cleanLocale(f?.locale) ?? requestLocaleFrom(req, f?.ws.locale ?? null);

// GET /<slug>/confirm?t=<token>: the link in a public follow's confirmation
// email. It only asks: mail scanners open every link in a message, so a GET
// that confirmed would sign up people who never clicked.
export async function GET(req: Request) {
  const f = await target(req);
  const locale = localeOf(req, f);
  if (!f) return invalidLink(locale);
  const t = publicStrings(locale);
  return followPage({ locale, ws: f.ws, title: t.confirmTitle, text: t.confirmText(what(t, f)), button: t.confirmButton });
}

// POST, same URL: the Confirm button above. Following again after an
// unsubscribe turns emails back on only here, on the click.
export async function POST(req: Request) {
  const f = await target(req);
  const locale = localeOf(req, f);
  if (!f) return invalidLink(locale);
  await confirmPublicFollow(f.id);
  const t = publicStrings(locale);
  const page = f.initiativeName ? "roadmap" : "changelog";
  return followPage({
    locale,
    ws: f.ws,
    title: t.followingTitle,
    text: t.followingText(what(t, f)),
    link: f.ws.pagesOn ? { href: `/${f.ws.slug}/${page}`, label: page === "roadmap" ? t.backToRoadmap : t.backToChangelog } : undefined,
  });
}
