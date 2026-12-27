import type { Metadata } from "next";
import { publicBase } from "@/lib/public-base";
import { notFound } from "next/navigation";
import { listPublicRoadmap } from "@/lib/roadmap";
import { InitiativeStatusPill } from "@/app/(app)/initiatives/InitiativeChip";
import { loadPublicWorkspace } from "../../PublicShell";
import { requestLocale } from "@/lib/i18n/server";
import { publicStrings } from "@/lib/i18n/public";
import { cut } from "@/lib/cut";

// The public roadmap, framed on the vendor's own site (docs, help center,
// changelog page). Read-only: no forms inside a third-party frame, so
// following happens on the full page, opened in a new tab. next.config.mjs
// lets any origin frame this path only.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false } };

const LANES = [
  { key: "now", tint: "var(--tint-blue)" },
  { key: "next", tint: "var(--tint-lilac)" },
  { key: "later", tint: "var(--tint-butter)" },
  { key: "shipped", tint: "var(--tint-mint)" },
] as const;

const short = (s: string) => (s.length > 140 ? `${cut(s, 139).trimEnd()}…` : s);

export default async function EmbedRoadmapPage(props: { params: Promise<{ slug: string }> }) {
  const params = await props.params;
  const ws = await loadPublicWorkspace(params.slug);
  if (!ws) notFound();
  const entries = await listPublicRoadmap(ws.id, { shippedLimit: 5 });
  const full = `${await publicBase(ws.slug)}/roadmap`;
  const locale = await requestLocale(ws.locale);
  const t = publicStrings(locale);

  return (
    <main lang={locale} style={{ padding: 12, background: "transparent" }}>
      {entries.length === 0 ? (
        <p className="text-md note">{t.roadmapEmpty}</p>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 200px), 1fr))", gap: 12, alignItems: "start" }}>
          {LANES.map(lane => {
            const cards = entries.filter(e => e.lane === lane.key);
            return (
              <section key={lane.key} aria-labelledby={`lane-${lane.key}`} className="col gap-2" style={{ background: lane.tint, borderRadius: "var(--r-xl)", padding: 12 }}>
                <h2 id={`lane-${lane.key}`} style={{ fontSize: "var(--fs-sm)", textTransform: "uppercase", letterSpacing: "var(--ls-cap)", margin: "2px 4px" }}>
                  {t.lanes[lane.key]} <span className="muted">· {cards.length}</span>
                </h2>
                {cards.map(e => (
                  <article key={e.id} className="col gap-2" style={{ background: "var(--surface)", borderRadius: "var(--r-lg)", padding: 12, overflowWrap: "anywhere" }}>
                    <h3 style={{ fontSize: "var(--fs-md)", lineHeight: 1.3, margin: 0 }}>{e.name}</h3>
                    {e.description && <p className="text-sm note" style={{ margin: 0 }}>{short(e.description)}</p>}
                    <div className="row"><InitiativeStatusPill status={e.status} label={t.initiative[e.status as keyof typeof t.initiative]} /></div>
                  </article>
                ))}
              </section>
            );
          })}
        </div>
      )}
      <p className="text-xs muted" style={{ margin: "12px 4px 0" }}>
        <a href={full} target="_blank" rel="noopener" style={{ textDecoration: "underline", color: "var(--text)" }}>{t.embedRoadmap.link}</a>{t.embedRoadmap.after}
      </p>
    </main>
  );
}
