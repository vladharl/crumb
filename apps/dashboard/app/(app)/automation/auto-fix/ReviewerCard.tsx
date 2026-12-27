"use client";

import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Card, CardHead, Switch } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { CHECK_LABELS } from "@/lib/agent/config";
import { gmailTime } from "@/lib/timefmt";
import { Info } from "../../insights/charts";
import { setAgent } from "../actions";

/** The background reviewer: what it may suggest. */
export function ReviewerCard({ canEdit, on, checks, lastRunAt }: { canEdit: boolean; on: boolean; checks: string[]; lastRunAt: string | null }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, start] = useTransition();
  const save = (next: { on: boolean; checks: string[] }) => start(async () => {
    const r = await setAgent(next);
    toast.show(r.ok ? { message: "Saved" } : { message: r.error, tone: "error" });
    if (r.ok) router.refresh();
  });
  return (
    <Card>
      <CardHead
        title={<>Suggestions <Info label="How suggestions work">Crumb looks over new requests every 10 minutes and asks you under Waiting on you, on Home. Nothing changes until you say yes.</Info></>}
        after={<Switch on={on} label="Suggestions" disabled={!canEdit || busy} onClick={() => save({ on: !on, checks })} />}
      />
      {on && (
        <div className="card-body col gap-3">
          {(Object.keys(CHECK_LABELS) as Array<keyof typeof CHECK_LABELS>).map(k => {
            const has = checks.includes(k);
            return (
              <div key={k} className="row gap-3 center">
                <span className="text-sm grow">{CHECK_LABELS[k]}</span>
                <Switch on={has} label={CHECK_LABELS[k]} disabled={!canEdit || busy}
                  onClick={() => save({ on: true, checks: has ? checks.filter(c => c !== k) : [...checks, k] })} />
              </div>
            );
          })}
          {lastRunAt && <span className="text-xs muted" suppressHydrationWarning>Last look {gmailTime(new Date(lastRunAt))}</span>}
        </div>
      )}
    </Card>
  );
}
