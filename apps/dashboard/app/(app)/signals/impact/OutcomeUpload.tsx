"use client";

import { useRef } from "react";
import { useTransition } from "@/lib/use-save";
import { Btn } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { uploadOutcomes } from "./actions";
import s from "../topics/topics.module.css";

/** Upload churn and conversion events. Rows already uploaded are skipped. */
export function OutcomeUpload() {
  const toast = useToast();
  const file = useRef<HTMLInputElement>(null);
  const [busy, start] = useTransition();
  const send = () => start(async () => {
    const f = file.current?.files?.[0];
    if (!f) { toast.show({ message: "Choose a file.", tone: "error" }); return; }
    const fd = new FormData();
    fd.set("file", f);
    const r = await uploadOutcomes(fd);
    if (!r.ok) { toast.show({ message: r.error, tone: "error" }); return; }
    const extra = [r.skipped ? `${r.skipped} unreadable` : null, r.unmatched ? `${r.unmatched} with no known account or email` : null].filter(Boolean).join(", ");
    toast.show({ message: `Added ${r.added} outcome${r.added === 1 ? "" : "s"}${extra ? `. Skipped ${extra}.` : "."}` });
    if (file.current) file.current.value = "";
  });
  return (
    <div className={s.form}>
      <div className="text-sm muted">A CSV or JSON file with an <span className="mono">account</span> or <span className="mono">email</span> column, an <span className="mono">outcome</span> column (churned or converted), a <span className="mono">date</span> column and, if you have it, a <span className="mono">value</span> in dollars. Accounts match by name. Uploading the same row twice adds it once.</div>
      <div className={s.actions}>
        <input ref={file} className={s.input} style={{ maxWidth: 360 }} type="file" accept=".csv,.json,.ndjson,.txt,text/csv,application/json" aria-label="Outcomes file" />
        <Btn sm variant="primary" disabled={busy} onClick={send}>{busy ? "Uploading…" : "Upload"}</Btn>
      </div>
    </div>
  );
}
