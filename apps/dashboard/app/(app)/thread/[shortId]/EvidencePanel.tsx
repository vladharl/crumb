"use client";

import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Card, CardHead, Pill } from "@crumb/ui";
import { useToast } from "@/components/toast";
import type { EvidenceRow } from "@/lib/signals/evidence";
import { unsortEvidence } from "../../inbox/evidence-actions";
import { LocalDate } from "@/components/LocalDate";

// App reviews, tester notes and public posts that teammates added to this
// request from the Inbox's "Not sorted yet".
export function EvidencePanel({ rows, canWrite }: { rows: EvidenceRow[]; canWrite: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const remove = (id: string) => start(async () => {
    const r = await unsortEvidence([id]);
    if (!r.ok) { toast.show({ message: "Couldn't take it off. Try again.", tone: "error" }); return; }
    router.refresh();
    toast.show({ message: "Taken off. It's back in Reports, All feedback." });
  });
  return (
    <Card>
      <CardHead title={`Reviews and posts · ${rows.length}`} />
      <div className="card-body col gap-3">
        {rows.map((r) => (
          <div key={r.id} className="col gap-1">
            <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
              <Pill>{r.source}</Pill>
              {r.rating != null && <span className="text-xs" style={{ color: "var(--rust-deep)" }} aria-label={`${r.rating} of 5 stars`}>{"★".repeat(r.rating)}{"☆".repeat(Math.max(0, 5 - r.rating))}</span>}
              {r.version && <span className="text-xs muted">{r.version}</span>}
              <LocalDate className="text-xs muted" at={r.atIso} />
              {r.url && <a className="text-xs" href={r.url} target="_blank" rel="noopener noreferrer">Open</a>}
              {canWrite && (
                <button type="button" className="text-xs link-btn" style={{ marginLeft: "auto", background: "none", border: 0, padding: 0, color: "var(--mute)", cursor: "pointer" }} onClick={() => remove(r.id)} disabled={pending}>
                  Take off
                </button>
              )}
            </div>
            <p className="text-sm" style={{ margin: 0 }}>{r.title ? <strong style={{ fontWeight: 500 }}>{/[.!?…]$/.test(r.title.trim()) ? r.title.trim() : `${r.title.trim()}.`} </strong> : null}{r.text}</p>
          </div>
        ))}
      </div>
    </Card>
  );
}
