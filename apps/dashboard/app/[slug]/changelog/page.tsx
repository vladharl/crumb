import type { Metadata } from "next";
import { publicBase } from "@/lib/public-base";
import { notFound } from "next/navigation";
import { listPublicChangelog } from "@/lib/changelog";
import { FollowForm } from "../FollowForm";
import { EntryMeta } from "./EntryMeta";
import { PublicShell, dayLabel, loadPublicWorkspace, publicMetadata } from "../PublicShell";
import { requestLocale } from "@/lib/i18n/server";
import { publicStrings } from "@/lib/i18n/public";

// Fresh on every request: turning the pages off takes effect at once.
export const dynamic = "force-dynamic";

export async function generateMetadata(props: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const params = await props.params;
  const ws = await loadPublicWorkspace(params.slug);
  if (!ws) return {};
  const meta = await publicMetadata(ws, "changelog", publicStrings(await requestLocale(ws.locale)).changelogMeta(ws.name));
  // Feed readers find the feeds from the page.
  return {
    ...meta,
    alternates: {
      ...meta.alternates,
      types: {
        "application/rss+xml": [{ url: `${await publicBase(ws.slug)}/changelog/rss.xml`, title: `${ws.name} changelog` }],
        "application/atom+xml": [{ url: `${await publicBase(ws.slug)}/changelog/atom.xml`, title: `${ws.name} changelog` }],
      },
    },
  };
}

export default async function PublicChangelogPage(props: { params: Promise<{ slug: string }> }) {
  const params = await props.params;
  const ws = await loadPublicWorkspace(params.slug);
  if (!ws) notFound();
  const entries = await listPublicChangelog(ws.id);
  const locale = await requestLocale(ws.locale);
  const t = publicStrings(locale);

  return (
    <PublicShell ws={ws} locale={locale} page="changelog" title={t.changelogTitle} width={720}>
      <section aria-labelledby="updates-head" className="card col gap-3" style={{ padding: 20 }}>
        <div className="col gap-1">
          <h2 id="updates-head" style={{ fontSize: "var(--fs-lg)" }}>{t.getUpdates}</h2>
          <p className="text-sm note">{t.getUpdatesNote}</p>
        </div>
        <FollowForm slug={ws.slug} initiativeId={null} label={t.yourEmail} cta={t.emailMeUpdates} locale={locale} />
        <p className="text-xs muted" style={{ margin: 0 }}>
          {t.feedReader} <a href={`${await publicBase(ws.slug)}/changelog/rss.xml`} style={{ color: "var(--text)", textDecoration: "underline" }}>RSS</a>
        </p>
      </section>

      {entries.length === 0 ? (
        <p className="text-md note">{t.changelogEmpty}</p>
      ) : (
        <ol style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {entries.map(e => (
            <li key={e.id} id={e.id} style={{ borderTop: "var(--border)", padding: "28px 0", scrollMarginTop: 16 }}>
              <article className="col gap-2" style={{ overflowWrap: "anywhere" }}>
                {e.publishedAt && (
                  <time className="eyebrow" dateTime={new Date(e.publishedAt).toISOString()}>{dayLabel(e.publishedAt, locale)}</time>
                )}
                <h2 style={{ fontSize: "var(--fs-xl)", lineHeight: 1.25 }}>{e.title}</h2>
                {e.body.trim() && (
                  <p className="text-md note" style={{ whiteSpace: "pre-wrap", maxWidth: "64ch" }}>{e.body.trim()}</p>
                )}
                <EntryMeta version={e.version} links={e.links} />
              </article>
            </li>
          ))}
        </ol>
      )}
    </PublicShell>
  );
}
