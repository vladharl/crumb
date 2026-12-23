"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { Btn, Dropdown, Pill } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { LANE_LABEL, LANES, type Lane } from "@/lib/flow/decide";
import type { Preview } from "@/lib/flow/run";
import { stopText } from "@/lib/flow/words";
import { tryRules } from "./actions";

// "Try on past requests": the saved rules on what already came in.
export function TryRules() {
  const toast = useToast();
  const [busy, start] = useTransition();
  const [p, setP] = useState<Preview | null>(null);
  const [lane, setLane] = useState<Lane | "all">("all");
  const go = () => start(async () => {
    const r = await tryRules().catch(() => ({ ok: false as const, error: "That didn't work. Try again." }));
    if (r.ok) setP(r.preview); else toast.show({ message: r.error, tone: "error" });
  });
  if (!p) return <div><Btn sm onClick={go} disabled={busy}>{busy ? "Trying…" : "Try on past requests"}</Btn></div>;
  const rows = p.rows.filter((r) => lane === "all" || r.lane === lane);
  return (
    <div className="wf-form col gap-2" aria-live="polite">
      <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
        <Dropdown ariaLabel="Show" value={lane} onChange={(v) => setLane(v as Lane | "all")}
          options={[{ value: "all", label: `All ${p.total}` }, ...LANES.map((l) => ({ value: l, label: `${LANE_LABEL[l]}: ${p.lanes[l]}` }))]} />
        <span className="row gap-1" style={{ marginLeft: "auto" }}>
          <Btn sm variant="ghost" onClick={go} disabled={busy}>Try again</Btn>
          <Btn sm variant="ghost" onClick={() => setP(null)}>Close</Btn>
        </span>
      </div>
      <div className="col" style={{ maxHeight: 340, overflowY: "auto" }}>
        {rows.length === 0 && <p className="text-sm muted" style={{ margin: 0 }}>None of the newest {p.rows.length}.</p>}
        {rows.map((r) => (
          <div key={r.shortId} className="row gap-3 center wf-row">
            <div className="col grow" style={{ minWidth: 0 }}>
              <Link href={`/thread/${r.shortId}`} className="text-sm truncate" style={{ color: "inherit" }}>{r.title}</Link>
              <span className="text-xs muted">{r.stopped ? stopText(r.stopped) : r.rule ?? "No rule matched"}</span>
            </div>
            <Pill>{LANE_LABEL[r.lane]}</Pill>
          </div>
        ))}
      </div>
    </div>
  );
}
