import { cache, type ReactNode } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { publicContext } from "@/lib/public-base";
import { publicWorkspace } from "@/lib/public-follows";
import { formatDate } from "@/lib/timefmt";
import { poweredByUrl, showPoweredBy } from "@/lib/growth";
import { readPortal } from "@/lib/portal/config";
import type { Locale } from "@/lib/i18n/locales";
import { publicDay, publicStrings } from "@/lib/i18n/public";
import { LanguagePick } from "./LanguagePick";
import { brandDot } from "@/lib/brand-dot";

// The public roadmap and changelog (/<slug>/roadmap, /<slug>/changelog): the
// vendor's pages for anyone with the link, no session and no dashboard chrome.
// They 404 until an admin turns them on (Settings, Branding).

type PublicWs = NonNullable<Awaited<ReturnType<typeof publicWorkspace>>>;
type PageKey = "ideas" | "roadmap" | "changelog";

// One query per request, shared by the page and its metadata.
export const loadPublicWorkspace = cache(publicWorkspace);

export async function publicMetadata(ws: Pick<PublicWs, "slug" | "name">, page: PageKey, description: string): Promise<Metadata> {
  const { origin, base } = await publicContext(ws.slug);
  const title = `${ws.name} ${page}`;
  const path = `${base}/${page}`;
  return {
    title: { absolute: title },
    description,
    ...(origin ? { metadataBase: new URL(origin) } : {}),
    alternates: { canonical: path },
    openGraph: { title, description, url: path, siteName: ws.name, type: "website" },
    twitter: { card: "summary", title, description },
  };
}

const HEX = /^#[0-9a-f]{6}$/i;

export async function PublicShell({ ws, locale, page, title, lede, width, children, actions, privateLink }: {
  ws: Pick<PublicWs, "slug" | "name" | "accent" | "planId" | "subscriptionStatus" | "trialEndsAt" | "portal">;
  // The visitor's language (lib/i18n/server requestLocale).
  locale: Locale;
  page: PageKey;
  title: string;
  lede?: string;
  width: number;
  children: ReactNode;
  // Beside the title (the ideas page's "Post an idea").
  actions?: ReactNode;
  // A private roadmap link: no nav to the public pages, which may be off.
  privateLink?: boolean;
}) {
  // Ideas shows first when the portal is on: it's where visitors act.
  const pages: PageKey[] = readPortal(ws.portal).enabled ? ["ideas", "roadmap", "changelog"] : ["roadmap", "changelog"];
  const base = (await publicContext(ws.slug)).base;
  const accent = HEX.test(ws.accent) ? brandDot(ws.accent) : null;
  const t = publicStrings(locale);
  return (
    <main lang={locale} style={{ minHeight: "100dvh", padding: "40px 16px 64px" }}>
      <div className="col gap-6" style={{ maxWidth: width, margin: "0 auto" }}>
        <header className="col gap-5">
          <div className="row gap-3" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
            <span className="row gap-2 serif text-lg">
              {accent && <span aria-hidden style={{ color: accent }}>&#9679;</span>}
              {ws.name}
            </span>
            {!privateLink && <nav aria-label={t.navLabel(ws.name)} className="seg">
              {pages.map(p => (
                <Link key={p} href={`${base}/${p}`} aria-current={p === page ? "page" : undefined}>
                  {t.nav[p]}
                </Link>
              ))}
            </nav>}
          </div>
          <div className="row gap-3" style={{ justifyContent: "space-between", alignItems: "flex-end", flexWrap: "wrap" }}>
            <div className="col gap-2" style={{ minWidth: 0 }}>
              <h1 style={{ fontSize: "var(--fs-3xl)", lineHeight: 1.1 }}>{title}</h1>
              {lede && <p className="text-md muted note">{lede}</p>}
            </div>
            {actions}
          </div>
        </header>
        {children}
        <footer className="row gap-3 text-xs muted" style={{ justifyContent: "center", alignItems: "center", flexWrap: "wrap", paddingTop: 24 }}>
          <LanguagePick locale={locale} label={t.language} />
          {showPoweredBy(ws) && (
            <a rel="nofollow" href={poweredByUrl(ws.slug, page === "ideas" ? "roadmap" : page)} style={{ color: "inherit" }}>{t.poweredBy}</a>
          )}
        </footer>
      </div>
      {/* The Follow disclosure's summary reads as a button, without the marker. */}
      <style dangerouslySetInnerHTML={{ __html: `
        .public-follow > summary { list-style: none; }
        .public-follow > summary::-webkit-details-marker { display: none; }
        .public-follow[open] > summary { margin-bottom: 12px; }
      ` }} />
    </main>
  );
}

export const dayLabel = (d: Date | string, locale: Locale = "en") => (locale === "en" ? formatDate(d, { utc: true }) : publicDay(locale, d));
