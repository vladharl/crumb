"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Card, CardHead, Pill } from "@crumb/ui";
import type { SpotState } from "@/lib/privacy/spot-check";
import { finishSpotCheckAction, markSpotItemAction } from "../../actions";

const pct = (n: number, d: number) => `${(Math.floor((1000 * n) / d) / 10).toFixed(1)}%`;

// One request at a time, as every teammate sees it after redaction. "No PHI"
// moves on; "Missed PHI" files a report (the request is quarantined at once).
export function SpotChecker({ state }: { state: SpotState }) {
  const router = useRouter();
  const [note, setNote] = useState("");
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const { size, checked, missed, finished, next } = state;

  const mark = (m: "clean" | "missed") => next && start(async () => {
    setError(null);
    const r = await markSpotItemAction(state.id, next.id, m, note);
    if (!r.ok) { setError(r.error); return; }
    setNote(""); setMissing(false);
    router.refresh();
  });
  const finish = () => start(async () => {
    const r = await finishSpotCheckAction(state.id);
    if (!r.ok) { setError(r.error); return; }
    router.refresh();
  });

  const result = checked ? `${pct(checked - missed, checked)} clean` : "Nothing checked yet";
  return (
    <Card id="spot-check">
      <CardHead
        title="PHI spot check"
        after={<Pill variant={missed ? "rust" : checked ? "green" : undefined}>{checked.toLocaleString("en-US")} of {size.toLocaleString("en-US")} · {result}</Pill>}
      />
      <div className="card-body col gap-3">
        <div style={{ height: 6, borderRadius: 3, background: "var(--line)", overflow: "hidden" }} aria-hidden>
          <div style={{ width: `${(100 * checked) / size}%`, height: "100%", background: "var(--accent)", transition: "width .3s" }} />
        </div>
        {finished || !next ? (
          <div className="col gap-2">
            <p className="text-sm" style={{ margin: 0 }}>
              {checked.toLocaleString("en-US")} requests checked. {missed ? `${missed} had PHI that redaction missed and are quarantined for review.` : "None had PHI that redaction missed."}
            </p>
            {!finished && <div><Btn sm onClick={finish} disabled={pending}>Close the spot check</Btn></div>}
            <a className="text-sm" href="/settings/privacy#phi-review">Back to Privacy and AI</a>
          </div>
        ) : (
          <>
            <article className="col gap-2" style={{ padding: 12, border: "var(--border)", borderRadius: 10, background: "var(--bg)" }}>
              <div className="row gap-2 center">
                <span className="mono text-sm muted">{next.shortId}</span>
                <strong className="text-sm">{next.title}</strong>
              </div>
              {next.body && <p className="text-sm" style={{ margin: 0, whiteSpace: "pre-wrap" }}>{next.body}</p>}
              {next.replies.map((r, i) => (
                <p key={i} className="text-sm muted" style={{ margin: 0, padding: "8px 10px", borderRadius: 8, background: "var(--surface-2)", whiteSpace: "pre-wrap" }}>{r}</p>
              ))}
            </article>
            {missing && (
              <input className="input" placeholder="What was missed, e.g. a name in the second reply" value={note}
                onChange={e => setNote(e.target.value)} aria-label="What was missed" autoFocus />
            )}
            {error && <p className="text-sm" style={{ color: "var(--rust-deep)", margin: 0 }}>{error}</p>}
            <div className="row gap-2">
              <Btn sm onClick={() => mark("clean")} disabled={pending}>No PHI</Btn>
              {missing
                ? <Btn sm variant="danger" onClick={() => mark("missed")} disabled={pending}>Report and quarantine</Btn>
                : <Btn sm variant="ghost" onClick={() => setMissing(true)} disabled={pending}>Missed PHI</Btn>}
              <span style={{ flex: 1 }} />
              <Btn sm variant="ghost" onClick={finish} disabled={pending}>Stop here</Btn>
            </div>
          </>
        )}
      </div>
    </Card>
  );
}
