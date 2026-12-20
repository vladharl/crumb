import type { PublicRoadmapEntry } from "@/lib/roadmap";
import { CONFIDENCE_LABEL, cleanConfidence, quarterLabel, timelineColumns } from "@/lib/roadmap-timeline";
import { InitiativeStatusPill } from "@/app/(app)/initiatives/InitiativeChip";
import { FollowForm } from "../FollowForm";
import { dayLabel } from "../PublicShell";

// The roadmap's cards as a board (Now, Next, Later, Shipped) or a timeline
// (one column per quarter). Shared by the public roadmap and the private
// audience links. `followSlug` offers Follow on each card (public page only).

const LANES = [
  { key: "now", label: "Now" },
  { key: "next", label: "Next" },
  { key: "later", label: "Later" },
  { key: "shipped", label: "Shipped" },
] as const;

const short = (s: string) => (s.length > 200 ? `${s.slice(0, 199).trimEnd()}…` : s);

function Card({ e, followSlug, showQuarter }: { e: PublicRoadmapEntry; followSlug: string | null; showQuarter: boolean }) {
  const conf = cleanConfidence(e.confidence);
  return (
    <article className="card col gap-3" style={{ padding: 16, overflowWrap: "anywhere" }}>
      <div className="col gap-1">
        <h3 style={{ fontSize: "var(--fs-lg)", lineHeight: 1.3 }}>{e.name}</h3>
        {e.description && <p className="text-sm note">{short(e.description)}</p>}
      </div>
      <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
        <InitiativeStatusPill status={e.status} />
        {e.lane === "shipped" && e.shippedAt && <time className="text-xs muted" dateTime={e.shippedAt}>{dayLabel(e.shippedAt)}</time>}
        {showQuarter && e.lane !== "shipped" && e.targetQuarter && <span className="text-xs muted">{quarterLabel(e.targetQuarter)}</span>}
        {e.lane !== "shipped" && conf && <span className="text-xs muted">{CONFIDENCE_LABEL[conf]}</span>}
        {e.asked && <span className="pill text-xs">Your team asked for this</span>}
      </div>
      {followSlug && e.lane !== "shipped" && (
        <details className="public-follow">
          <summary className="btn sm">Follow</summary>
          <FollowForm slug={followSlug} initiativeId={e.id} label={`Email me when ${e.name} moves`} cta="Follow" />
        </details>
      )}
    </article>
  );
}

const GRID = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))", gap: 24, alignItems: "start" } as const;
const HEAD = { fontSize: "var(--fs-sm)", textTransform: "uppercase", letterSpacing: "var(--ls-cap)" } as const;

export function RoadmapBody({ entries, view, followSlug }: { entries: PublicRoadmapEntry[]; view: "board" | "timeline"; followSlug: string | null }) {
  if (entries.length === 0) return <p className="text-md note">Nothing on the roadmap yet. Check back soon.</p>;
  if (view === "timeline") {
    const cols = timelineColumns(entries);
    if (cols.length === 0) return <p className="text-md note">Nothing scheduled right now.</p>;
    return (
      <div style={GRID}>
        {cols.map(c => (
          <section key={c.key} aria-labelledby={`q-${c.key}`} className="col gap-3">
            <h2 id={`q-${c.key}`} style={HEAD}>{c.label}</h2>
            {c.entries.map(e => <Card key={e.id} e={e} followSlug={followSlug} showQuarter={false} />)}
          </section>
        ))}
      </div>
    );
  }
  return (
    <div style={GRID}>
      {LANES.map(lane => {
        const cards = entries.filter(e => e.lane === lane.key);
        return (
          <section key={lane.key} aria-labelledby={`lane-${lane.key}`} className="col gap-3">
            <h2 id={`lane-${lane.key}`} style={HEAD}>{lane.label}</h2>
            {cards.length === 0 && <p className="text-sm muted note">Nothing here right now.</p>}
            {cards.map(e => <Card key={e.id} e={e} followSlug={followSlug} showQuarter />)}
          </section>
        );
      })}
    </div>
  );
}
