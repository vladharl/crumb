import type { PublicRoadmapEntry } from "@/lib/roadmap";
import { cleanConfidence, timelineColumns } from "@/lib/roadmap-timeline";
import { InitiativeStatusPill } from "@/app/(app)/initiatives/InitiativeChip";
import type { Locale } from "@/lib/i18n/locales";
import { publicStrings, type PublicStrings } from "@/lib/i18n/public";
import { FollowForm } from "../FollowForm";
import { dayLabel } from "../PublicShell";
import { cut } from "@/lib/cut";

// The roadmap's cards as a board (Now, Next, Later, Shipped) or a timeline
// (one column per quarter). Shared by the public roadmap and the private
// audience links. `followSlug` offers Follow on each card (public page only).

const LANES = ["now", "next", "later", "shipped"] as const;

// "2027-Q1" in the reader's words ("Q1 2027", "2027年 第1四半期").
const QUARTER_KEY = /^(\d{4})-Q([1-4])$/;
const quarterIn = (t: PublicStrings, key: string) => {
  const m = key.match(QUARTER_KEY);
  return m ? t.quarter(Number(m[2]), Number(m[1])) : key === "undated" ? t.noDate : key;
};

const short = (s: string) => (s.length > 200 ? `${cut(s, 199).trimEnd()}…` : s);

function Card({ e, followSlug, showQuarter, locale }: { e: PublicRoadmapEntry; followSlug: string | null; showQuarter: boolean; locale: Locale }) {
  const conf = cleanConfidence(e.confidence);
  const t = publicStrings(locale);
  return (
    <article className="card col gap-3" style={{ padding: 16, overflowWrap: "anywhere" }}>
      <div className="col gap-1">
        <h3 style={{ fontSize: "var(--fs-lg)", lineHeight: 1.3 }}>{e.name}</h3>
        {e.description && <p className="text-sm note">{short(e.description)}</p>}
      </div>
      <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
        <InitiativeStatusPill status={e.status} label={t.initiative[e.status as keyof PublicStrings["initiative"]]} />
        {e.lane === "shipped" && e.shippedAt && <time className="text-xs muted" dateTime={e.shippedAt}>{dayLabel(e.shippedAt, locale)}</time>}
        {showQuarter && e.lane !== "shipped" && e.targetQuarter && <span className="text-xs muted">{quarterIn(t, e.targetQuarter)}</span>}
        {e.lane !== "shipped" && conf && <span className="text-xs muted">{t.confidence[conf]}</span>}
        {e.asked && <span className="pill text-xs">{t.yourTeamAsked}</span>}
      </div>
      {followSlug && e.lane !== "shipped" && (
        <details className="public-follow">
          <summary className="btn sm">{t.follow}</summary>
          <FollowForm slug={followSlug} initiativeId={e.id} label={t.followLabel(e.name)} cta={t.follow} locale={locale} />
        </details>
      )}
    </article>
  );
}

const GRID = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))", gap: 24, alignItems: "start" } as const;
const HEAD = { fontSize: "var(--fs-sm)", textTransform: "uppercase", letterSpacing: "var(--ls-cap)" } as const;

export function RoadmapBody({ entries, view, followSlug, locale = "en" }: { entries: PublicRoadmapEntry[]; view: "board" | "timeline"; followSlug: string | null; locale?: Locale }) {
  const t = publicStrings(locale);
  if (entries.length === 0) return <p className="text-md note">{t.roadmapEmpty}</p>;
  if (view === "timeline") {
    const cols = timelineColumns(entries);
    if (cols.length === 0) return <p className="text-md note">{t.nothingScheduled}</p>;
    return (
      <div style={GRID}>
        {cols.map(c => (
          <section key={c.key} aria-labelledby={`q-${c.key}`} className="col gap-3">
            <h2 id={`q-${c.key}`} style={HEAD}>{quarterIn(t, c.key)}</h2>
            {c.entries.map(e => <Card key={e.id} e={e} followSlug={followSlug} showQuarter={false} locale={locale} />)}
          </section>
        ))}
      </div>
    );
  }
  return (
    <div style={GRID}>
      {LANES.map(lane => {
        const cards = entries.filter(e => e.lane === lane);
        return (
          <section key={lane} aria-labelledby={`lane-${lane}`} className="col gap-3">
            <h2 id={`lane-${lane}`} style={HEAD}>{t.lanes[lane]}</h2>
            {cards.length === 0 && <p className="text-sm muted note">{t.nothingHere}</p>}
            {cards.map(e => <Card key={e.id} e={e} followSlug={followSlug} showQuarter locale={locale} />)}
          </section>
        );
      })}
    </div>
  );
}
