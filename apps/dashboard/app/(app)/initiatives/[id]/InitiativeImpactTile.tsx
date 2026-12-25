import { Card, CardHead, Pill } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { loadImpact } from "./load";

function pct(before: number, after: number): string {
  if (before === 0) return after > 0 ? `0 → ${after}` : "no change";
  const delta = ((after - before) / before) * 100;
  const sign = delta >= 0 ? "+" : "";
  return `${before} → ${after} (${sign}${delta.toFixed(0)}%)`;
}

export async function InitiativeImpactTile({ id }: { id: string }) {
  const { workspace } = await getActiveSession();
  const impact = await loadImpact(workspace, id);
  if (!impact) return null;
  const { names, days, adoption, beforeS, afterS } = impact;

  return (
    <Card>
      <CardHead title="Impact since shipping" after={<Pill ring>{names.length} event{names.length > 1 ? "s" : ""}</Pill>} />
      <div className="card-body col gap-3">
        {adoption && (
          <div className="col gap-1">
            <span className="eyebrow">Adoption · customers active {days}d before → after</span>
            <span className="text-md">{pct(adoption.before, adoption.after)}</span>
          </div>
        )}
        {(beforeS != null || afterS != null) && (
          <div className="col gap-1">
            <span className="eyebrow">Feedback sentiment · {days}d before → after</span>
            <span className="text-md">
              {beforeS != null ? beforeS.toFixed(2) : "—"} → {afterS != null ? afterS.toFixed(2) : "—"}
            </span>
          </div>
        )}
        <span className="text-2xs muted">Tracked: {names.join(", ")}</span>
      </div>
    </Card>
  );
}
