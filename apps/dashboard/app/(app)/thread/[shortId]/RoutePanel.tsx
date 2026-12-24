"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Card, CardHead, Dropdown, Pill } from "@crumb/ui";
import { errorMessage } from "@/lib/action-error";
import { LANES, type CheckKey, type Lane } from "@/lib/flow/decide";
import { LANE_NAME, laneWords } from "@/lib/flow/place";
import { CHECK_TEXT, stopText } from "@/lib/flow/words";
import { moveLane } from "./fix-actions";

export type RouteView = {
  lane: Lane;
  dial: string;
  decision: { rule: string | null; type: string; stopped: string | null; checks: Array<{ key: string; ok: boolean }>; at: string; movedBy: string | null; first: Lane } | null;
  verdict: { merged: boolean; by: string | null; at: string; noReview: boolean } | null;
  told: string | null;
};

const TYPE: Record<string, string> = { bug: "a bug", idea: "an idea", question: "a question", integration: "an integration request" };
const day = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

// Where the request goes and why (lib/flow): the record a teammate, an
// engineer or an auditor can read, and the place to correct it.
export function RoutePanel({ itemShortId, route, canMove, canFix }: { itemShortId: string; route: RouteView; canMove: boolean; canFix: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const { lane, decision: d, verdict, told } = route;
  const move = (to: Lane) => start(async () => {
    setError(null);
    const r = await moveLane(itemShortId, to).catch(() => ({ ok: false as const, error: "failed" }));
    if (r.ok) router.refresh(); else setError(r.error);
  });
  return (
    <Card>
      <CardHead title="Goes to" after={canMove
        ? <Dropdown size="sm" ariaLabel="Goes to" value={lane} disabled={pending} onChange={(v) => { if (v !== lane) move(v as Lane); }}
            options={LANES.filter((l) => l !== "fix" || canFix || lane === "fix").map((l) => ({ value: l, label: LANE_NAME[l] }))} />
        : <Pill>{LANE_NAME[lane]}</Pill>} />
      <div className="card-body col gap-2 text-sm">
        {d && <Line label="Rule" at={d.at}>{d.rule ?? "No rule matched"}<span className="muted"> · read as {TYPE[d.type] ?? d.type}</span></Line>}
        {d && d.checks.length > 0 && (
          <Line label="Checks">
            {d.stopped ? stopText(d.stopped, route.dial) : "All passed"}
            <details>
              <summary className="text-xs muted" style={{ cursor: "pointer" }}>See all {d.checks.length}</summary>
              <ul className="text-xs" style={{ margin: "6px 0 0", padding: 0, listStyle: "none", lineHeight: 1.7 }}>
                {d.checks.map((c) => <li key={c.key}><span aria-hidden="true">{c.ok ? "✓" : "✕"}</span><span className="sr-only">{c.ok ? "Passed: " : "Not passed: "}</span> {CHECK_TEXT[c.key as CheckKey] ?? c.key}</li>)}
              </ul>
            </details>
          </Line>
        )}
        {d?.movedBy && <Line label="Moved">By {d.movedBy}, from {laneWords(d.first)}</Line>}
        {verdict && <Line label={!verdict.merged ? "Turned down" : verdict.noReview ? "Shipped" : "Approved"} at={verdict.at}>{verdict.noReview ? "Without approval" : verdict.by ? `By ${verdict.by} on GitHub` : "On GitHub"}</Line>}
        {told && <Line label="Customer told" at={told}>By email</Line>}
        {error && <p role="alert" className="text-xs" style={{ margin: 0, color: "var(--err-text)" }}>{errorMessage(error)}</p>}
      </div>
    </Card>
  );
}

function Line({ label, at, children }: { label: string; at?: string; children: React.ReactNode }) {
  return (
    <div className="col" style={{ gap: 1 }}>
      <span className="row text-xs muted" style={{ justifyContent: "space-between" }}><span>{label}</span>{at && <time dateTime={at} suppressHydrationWarning>{day(at)}</time>}</span>
      <div style={{ lineHeight: 1.5 }}>{children}</div>
    </div>
  );
}
