"use client";

import { useState, type ReactNode } from "react";
import { useTransition } from "@/lib/use-save";
import { Btn } from "@crumb/ui";
import { openOriginalAction } from "@/app/(app)/thread/[shortId]/phi-actions";
import type { Original } from "@/lib/privacy/vault";

// One vault entry: a reviewer gives a reason, then sees the original. The
// opening is logged (security log, phi.original_viewed). Used on the thread's
// Health information card and on Settings > Privacy and AI.

export const FIELD_LABEL: Record<string, string> = { title: "Title", body: "Description", reply: "Message", file: "File" };
export const WHY_LABEL: Record<string, string> = { redacted: "Redacted", held: "Held", quarantine: "Quarantined" };

export function PhiOriginal({ id, label }: { id: string; label: ReactNode }) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [shown, setShown] = useState<Original | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function submit() {
    setError(null);
    start(async () => {
      const r = await openOriginalAction(id, reason);
      if (!r.ok) { setError(r.error); return; }
      setShown(r.value ?? null); setAsking(false); setReason("");
    });
  }

  return (
    <div className="col gap-2 phi-original" style={{ borderTop: "1px solid var(--line)", paddingTop: 8 }}>
      <div className="row gap-2 center" style={{ justifyContent: "space-between" }}>
        <span className="text-sm">{label}</span>
        {shown ? <Btn sm variant="ghost" onClick={() => setShown(null)}>Hide</Btn>
          : !asking && <Btn sm onClick={() => setAsking(true)}>Open original</Btn>}
      </div>
      {asking && (
        <div className="col gap-2">
          <input className="input" autoFocus placeholder="Why do you need it? (logged)" aria-label="Reason" value={reason}
            onChange={e => setReason(e.target.value)} onKeyDown={e => { if (e.key === "Enter") submit(); }} />
          <div className="row gap-2">
            <Btn sm onClick={() => { setAsking(false); setReason(""); }} disabled={pending}>Cancel</Btn>
            <Btn sm variant="primary" onClick={submit} disabled={pending || reason.trim().length < 5}>Open</Btn>
          </div>
        </div>
      )}
      {error && <span className="text-xs" style={{ color: "var(--err-text)" }}>{error}</span>}
      {shown?.kind === "text" && (
        <pre className="text-sm" style={{ whiteSpace: "pre-wrap", margin: 0, padding: 8, background: "var(--err-bg)", border: "1px solid var(--err-border)", borderRadius: 8 }}>{shown.text || "(empty)"}</pre>
      )}
      {shown?.kind === "file" && (shown.dataUrl
        ? shown.contentType.startsWith("image/")
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={shown.dataUrl} alt={shown.filename ?? "Original file"} style={{ maxWidth: "100%", borderRadius: 8, border: "1px solid var(--err-border)" }} />
          : <a className="btn sm" href={shown.dataUrl} download={shown.filename ?? "original"}>Download original</a>
        : <span className="text-xs muted">This file type can't be shown here.</span>)}
    </div>
  );
}
