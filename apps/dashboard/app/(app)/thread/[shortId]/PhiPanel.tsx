"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Card, CardHead, Pill } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { FIELD_LABEL, PhiOriginal, WHY_LABEL } from "@/components/PhiOriginal";
import type { PhiPanelData } from "@/lib/privacy/phi-panel";
import { reportPhiAction, resolvePhiAction } from "./phi-actions";

// The thread's Health information card. Anyone can report PHI that redaction
// missed, which quarantines the request at once. PHI reviewers resolve the
// report and open originals, with a logged reason.

const ago = (iso: string) => {
  const m = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  return m < 60 ? `${m}m ago` : m < 2880 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};

export function PhiPanel({ shortId, data, demo }: { shortId: string; data: PhiPanelData; demo: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [reporting, setReporting] = useState(false);
  const [note, setNote] = useState("");
  const [terms, setTerms] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const q = data.quarantine;

  function report() {
    setError(null);
    start(async () => {
      const r = await reportPhiAction(shortId, note);
      if (!r.ok) { setError(r.error); return; }
      setReporting(false); setNote("");
      toast.show({ message: `${shortId} is quarantined. A reviewer will check it.` });
      router.refresh();
    });
  }

  function resolve(outcome: "release" | "confirm") {
    if (!q) return;
    setError(null);
    start(async () => {
      const list = terms.split(/[,\n]/).map(t => t.trim()).filter(Boolean);
      const r = await resolvePhiAction(shortId, q.incidentId, outcome, list, "");
      if (!r.ok) { setError(r.error); return; }
      toast.show({ message: outcome === "release" ? `${shortId} is released.` : `Removed ${r.value} ${r.value === 1 ? "item" : "items"} of PHI from ${shortId}.` });
      setTerms("");
      router.refresh();
    });
  }

  return (
    <Card>
      <CardHead title="Health information" after={q ? <Pill variant="rust">Quarantined</Pill> : <Pill>Protected</Pill>} />
      <div className="card-body col gap-3">
        {q ? (
          <>
            <p className="text-sm" style={{ margin: 0 }}>
              Reported {ago(q.at)}{q.reportedBy ? ` by ${q.reportedBy}` : ""}. The text is hidden from everyone, AI and webhooks included.
            </p>
            {q.note && <p className="text-sm muted" style={{ margin: 0 }}>“{q.note}”</p>}
            {data.reviewer && !demo && (
              <div className="col gap-2">
                <input className="input" placeholder="Missed terms, e.g. Zebulon Ruiz" aria-label="Missed terms"
                  value={terms} onChange={e => setTerms(e.target.value)} />
                <div className="row gap-2" style={{ flexWrap: "wrap" }}>
                  <Btn sm variant="primary" disabled={pending || !terms.trim()} onClick={() => resolve("confirm")}>Remove and restore</Btn>
                  <Btn sm variant="ghost" disabled={pending} onClick={() => resolve("release")}>False alarm, release</Btn>
                </div>
              </div>
            )}
            {!data.reviewer && <p className="text-xs muted" style={{ margin: 0 }}>A PHI reviewer will remove what was missed.</p>}
          </>
        ) : reporting ? (
          <div className="col gap-2">
            <textarea className="input" rows={2} autoFocus placeholder="What was missed? Don't paste the PHI itself." aria-label="What was missed"
              value={note} onChange={e => setNote(e.target.value)} />
            <div className="row gap-2">
              <Btn sm onClick={() => { setReporting(false); setNote(""); }} disabled={pending}>Cancel</Btn>
              <Btn sm variant="primary" onClick={report} disabled={pending}>Quarantine and report</Btn>
            </div>
          </div>
        ) : (
          <div className="row gap-2 center" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
            <span className="text-sm muted">The 18 HIPAA identifiers are removed on arrival.</span>
            {!demo && <Btn sm onClick={() => setReporting(true)}>Report missed PHI</Btn>}
          </div>
        )}
        {error && <span className="text-xs" style={{ color: "var(--err-text)" }}>{error}</span>}
        {data.reviewer && data.originals.length > 0 && (
          <div className="col gap-2">
            <span className="eyebrow">Originals in the vault</span>
            {data.originals.map(o => (
              <PhiOriginal key={o.id} id={o.id}
                label={`${o.field === "file" && o.filename ? o.filename : FIELD_LABEL[o.field] ?? o.field} · ${WHY_LABEL[o.why] ?? o.why} ${ago(o.at)}`} />
            ))}
          </div>
        )}
      </div>
    </Card>
  );
}
