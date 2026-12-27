"use client";

import { useEffect, useState } from "react";
import { useTransition } from "@/lib/use-save";
import { Btn, Dropdown } from "@crumb/ui";
import { useToast } from "@/components/toast";
import type { SampleRow } from "@/lib/signals/accuracy";
import { sourceLabel } from "@/lib/signals/types";
import { reviewSample } from "../actions";
import s from "../topics.module.css";

const NONE = "none";
const SENT = [{ value: "-1", label: "Negative" }, { value: "0", label: "Mixed" }, { value: "1", label: "Positive" }];
const bucket = (v: number | null) => v == null ? null : v <= -0.25 ? "-1" : v >= 0.25 ? "1" : "0";

function Card({ r, topics, onDone }: { r: SampleRow; topics: Array<{ id: string; name: string }>; onDone: (id: string) => void }) {
  const toast = useToast();
  const [topic, setTopic] = useState(r.topic_id ?? NONE);
  const [sent, setSent] = useState(bucket(r.sentiment) ?? "0");
  const [busy, start] = useTransition();
  const changed = topic !== (r.topic_id ?? NONE) || sent !== bucket(r.sentiment);
  const save = () => start(async () => {
    const res = await reviewSample(r.id, topic === NONE ? null : topic, r.sentiment == null && sent === "0" ? null : (Number(sent) as -1 | 0 | 1));
    if (!res.ok) { toast.show({ message: res.error, tone: "error" }); return; }
    onDone(r.id);
  });
  return (
    <div className={s.review}>
      <div className="text-xs muted">{sourceLabel(r.kind)}{r.rating != null ? ` · ${r.rating} stars` : ""}{r.lang ? ` · ${r.lang}` : ""}</div>
      {r.title && <div style={{ fontWeight: 600 }}>{r.title}</div>}
      <div>{r.body}</div>
      {r.gist && r.lang !== "en" && <div className="text-sm muted" style={{ fontStyle: "italic" }}>In English: {r.gist}</div>}
      <div className={s.actions}>
        <span className="text-xs muted">Topic</span>
        <Dropdown size="sm" ariaLabel="Topic" value={topic} onChange={setTopic} searchable={topics.length > 8}
          options={[{ value: NONE, label: "No topic" }, ...topics.map(t => ({ value: t.id, label: t.name }))]} buttonStyle={{ width: "auto", minWidth: 180 }} />
        <span className="text-xs muted">Sentiment</span>
        <Dropdown size="sm" ariaLabel="Sentiment" value={sent} onChange={setSent} options={SENT} buttonStyle={{ width: "auto" }} />
        <div style={{ flex: 1 }} />
        <Btn sm variant={changed ? "primary" : "ghost"} disabled={busy} onClick={save}>{changed ? "Save fix" : "Looks right"}</Btn>
      </div>
    </div>
  );
}

/** Random signals Crumb AI sorted, for a teammate to check. Each check feeds the accuracy report. */
export function ReviewQueue({ rows: initial, topics }: { rows: SampleRow[]; topics: Array<{ id: string; name: string }> }) {
  // The sample is fixed when the page opens: a save refreshes the page's data,
  // and a fresh sample would keep showing the same topic first.
  // Once every one is checked, the next sample takes its place.
  const [rows, setRows] = useState(initial);
  const [gone, setGone] = useState<Set<string>>(new Set());
  const left = rows.filter(r => !gone.has(r.id));
  const more = left.length === 0 && initial.some(r => !gone.has(r.id));
  useEffect(() => { if (more) setRows(initial); }, [more, initial]);
  if (!left.length) return <div className={s.note} style={{ borderTop: 0 }}>All checked.</div>;
  return (
    <div className={s.reviews}>
      {left.map(r => <Card key={r.id} r={r} topics={topics} onDone={id => setGone(g => new Set(g).add(id))} />)}
    </div>
  );
}
