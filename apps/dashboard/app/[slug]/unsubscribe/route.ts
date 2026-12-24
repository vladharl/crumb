import { publicBase } from "@/lib/public-base";
import { NextResponse } from "next/server";
import { followFromUnsubscribeLink, unsubscribePublicFollows } from "@/lib/public-follows";
import { followPage, invalidLink } from "../follow-page";
import { cleanLocale } from "@/lib/i18n/locales";
import { publicStrings } from "@/lib/i18n/public";
import { requestLocaleFrom } from "@/lib/i18n/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const target = (req: Request) => {
  const q = new URL(req.url).searchParams;
  return followFromUnsubscribeLink(q.get("f") ?? "", q.get("s") ?? "");
};

// GET /<slug>/unsubscribe?f=<follow id>&s=<signature>: the link in every
// public follow update. It only asks: mail scanners open every link in a
// message, so a GET that wrote would silently unsubscribe people.
export async function GET(req: Request) {
  const f = await target(req);
  const locale = cleanLocale(f?.locale) ?? requestLocaleFrom(req, f?.ws.locale ?? null);
  if (!f) return invalidLink(locale);
  const t = publicStrings(locale);
  return followPage({
    locale,
    ws: f.ws,
    title: t.stopTitle(f.ws.name),
    text: t.stopText(f.ws.name),
    button: t.unsubscribeButton,
  });
}

// POST, same URL: the button above, or an RFC 8058 one-click from the inbox
// (body List-Unsubscribe=One-Click, what the List-Unsubscribe-Post header
// advertises), which gets no page.
export async function POST(req: Request) {
  const f = await target(req);
  const locale = cleanLocale(f?.locale) ?? requestLocaleFrom(req, f?.ws.locale ?? null);
  if (!f) return invalidLink(locale);
  await unsubscribePublicFollows(f);
  const t = publicStrings(locale);
  const form = await req.formData().catch(() => null);
  if (form?.get("List-Unsubscribe") === "One-Click") return new NextResponse(null, { status: 200 });
  return followPage({
    locale,
    ws: f.ws,
    title: t.unsubscribedTitle,
    text: t.unsubscribedText(f.ws.name),
    link: f.ws.pagesOn ? { href: `${await publicBase(f.ws.slug)}/roadmap`, label: t.backToRoadmap } : undefined,
  });
}
