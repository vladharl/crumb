import type { Metadata } from "next";
import { publicBase } from "@/lib/public-base";
import { notFound } from "next/navigation";
import { listPublicChangelog } from "@/lib/changelog";
import { dayLabel, loadPublicWorkspace } from "../../PublicShell";
import { EntryMeta } from "../EntryMeta";
import { requestLocale } from "@/lib/i18n/server";
import { publicStrings } from "@/lib/i18n/public";
import { cut } from "@/lib/cut";

// The public changelog, framed on the vendor's own site. Read-only, like the
// roadmap embed: following happens on the full page, opened in a new tab.
// next.config.mjs lets any origin frame this path only.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false } };

const short = (s: string) => (s.length > 280 ? `${cut(s, 279).trimEnd()}…` : s);

export default async function EmbedChangelogPage(props: { params: Promise<{ slug: string }> }) {
  const params = await props.params;
  const ws = await loadPublicWorkspace(params.slug);
  if (!ws) notFound();
  const entries = (await listPublicChangelog(ws.id)).slice(0, 10);
  const full = `${await publicBase(ws.slug)}/changelog`;
  const locale = await requestLocale(ws.locale);
  const t = publicStrings(locale);

  return (
    <main lang={locale} style={{ padding: 12, background: "transparent" }}>
      {entries.length === 0 ? (
        <p className="text-md note">{t.changelogEmpty}</p>
      ) : (
        <ol style={{ listStyle: "none", margin: 0, padding: 0 }} className="col gap-3">
          {entries.map(e => (
            <li key={e.id}>
              <article className="col gap-2" style={{ background: "var(--surface)", borderRadius: "var(--r-lg)", padding: 14, overflowWrap: "anywhere" }}>
                {e.publishedAt && <time className="eyebrow" dateTime={e.publishedAt.toISOString()}>{dayLabel(e.publishedAt, locale)}</time>}
                <h2 style={{ fontSize: "var(--fs-md)", lineHeight: 1.3, margin: 0 }}>
                  <a href={`${full}#${e.id}`} target="_blank" rel="noopener" style={{ color: "inherit", textDecoration: "none" }}>{e.title}</a>
                </h2>
                {e.body.trim() && <p className="text-sm note" style={{ margin: 0, whiteSpace: "pre-wrap" }}>{short(e.body.trim())}</p>}
                <EntryMeta version={e.version} links={e.links} />
              </article>
            </li>
          ))}
        </ol>
      )}
      <p className="text-xs muted" style={{ margin: "12px 4px 0" }}>
        <a href={full} target="_blank" rel="noopener" style={{ textDecoration: "underline", color: "var(--text)" }}>{t.embedChangelog.link}</a>{t.embedChangelog.after}
      </p>
    </main>
  );
}
