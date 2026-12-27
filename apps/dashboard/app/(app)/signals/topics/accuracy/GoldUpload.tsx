"use client";

import { useRef, useState } from "react";
import { useTransition } from "@/lib/use-save";
import { Btn } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { uploadGoldSet } from "../actions";
import s from "../topics.module.css";

/** Upload labeled examples. The test runs within 5 minutes. */
export function GoldUpload() {
  const toast = useToast();
  const file = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [busy, start] = useTransition();
  const send = () => start(async () => {
    const f = file.current?.files?.[0];
    if (!f) { toast.show({ message: "Choose a file.", tone: "error" }); return; }
    const fd = new FormData();
    fd.set("file", f); fd.set("name", name);
    const r = await uploadGoldSet(fd);
    if (!r.ok) { toast.show({ message: r.error, tone: "error" }); return; }
    toast.show({ message: `Queued ${r.rows} rows${r.skipped ? `, skipped ${r.skipped} without a label` : ""}. Results within 5 minutes.` });
    setName(""); if (file.current) file.current.value = "";
  });
  return (
    <div className={s.form}>
      <div className="text-sm muted">A CSV or JSON file with a <span className="mono">text</span> column and a <span className="mono">topic</span> column (a topic name, or &quot;none&quot;), a <span className="mono">sentiment</span> column (negative, mixed or positive), or both. Up to 2,000 rows. Rows are not saved as feedback.</div>
      <div className={s.grid}>
        <label className={s.field}>Name<input className={s.input} value={name} maxLength={120} onChange={e => setName(e.target.value)} placeholder="Q1 support tickets, hand-labeled" /></label>
        <label className={s.field}>File<input ref={file} className={s.input} type="file" accept=".csv,.json,.ndjson,.txt,text/csv,application/json" /></label>
      </div>
      <div className={s.actions}><Btn sm variant="primary" disabled={busy} onClick={send}>{busy ? "Uploading…" : "Run test"}</Btn></div>
    </div>
  );
}
