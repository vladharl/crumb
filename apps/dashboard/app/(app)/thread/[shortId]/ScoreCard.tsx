import { Card, CardHead } from "@crumb/ui";
import { formatScore } from "@/lib/scoring";
import type { ItemScore } from "@/lib/scoring-db";

// The request's score under the workspace formula, and the inputs it read.
export function ScoreCard({ score }: { score: ItemScore }) {
  return (
    <Card>
      <CardHead title={score.name} after={<span className="mono text-sm" style={{ fontWeight: 600 }}>{formatScore(score.value)}</span>} />
      <div className="card-body col gap-2">
        <div className="row gap-2" style={{ flexWrap: "wrap" }}>
          {score.inputs.map(i => (
            <span key={i.name} className="text-2xs" style={{ padding: "2px 7px", borderRadius: 999, background: "var(--tint-lilac)" }}>
              {i.name} <span className="mono">{i.value === null ? "not set" : formatScore(i.value)}</span>
            </span>
          ))}
        </div>
        <p className="mono text-2xs muted" style={{ margin: 0, overflowWrap: "anywhere" }}>{score.formula}</p>
      </div>
    </Card>
  );
}
