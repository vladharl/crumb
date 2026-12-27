import Link from "next/link";
import { Pill } from "@crumb/ui";
import type { SignalRow } from "@/lib/signals/query";
import { sourceLabel } from "@/lib/signals/types";
import { PLATFORM_LABEL, langLabel } from "@/lib/signals/scope";
import { LocalDate } from "@/components/LocalDate";
import { TopicPicker } from "./TopicPicker";
import s from "./signals.module.css";

function mood(v: number | null): { label: string; cls: string } | null {
  if (v == null) return null;
  if (v <= -0.25) return { label: "Negative", cls: s.moodNeg };
  if (v >= 0.25) return { label: "Positive", cls: s.moodPos };
  return { label: "Mixed", cls: s.moodMid };
}

export function Stars({ n }: { n: number }) {
  return (
    <span className={s.stars} aria-label={`${n} of 5 stars`}>
      {"★".repeat(n)}<span className={s.starsOff}>{"★".repeat(5 - n)}</span>
    </span>
  );
}

/** With `topics`, an admin or PM can move each signal to another topic. */
export function SignalList({ rows, topics }: { rows: SignalRow[]; topics?: Array<{ id: string; name: string }> }) {
  return (
    <div className={s.list}>
      {rows.map(r => { const m = mood(r.sentiment); return (
        <div key={r.id} className={s.row}>
          <div className={s.rowHead}>
            <span>{sourceLabel(r.kind)}</span>
            {r.rating != null && <Stars n={r.rating} />}
            {r.channel === "beta" && <Pill variant="amber">Beta</Pill>}
            <span><LocalDate at={r.occurred_at} time="today" /></span>
          </div>
          {r.title && <div className={s.rowTitle}>{r.title}</div>}
          <div className={s.rowBody}>{r.body}</div>
          {r.gist && r.lang && r.lang !== "en" && <div className={s.gist}>In English: {r.gist}</div>}
          {(topics || r.topic || m) && (
            <div className={s.topicLine}>
              {m && <span className={`${s.mood} ${m.cls}`}>{m.label}</span>}
              {topics
                ? <TopicPicker signalId={r.id} current={r.topic_id} topics={topics} />
                : r.topic && <Link className={s.topicChip} href={`/signals/topics/${r.topic_id}`}>{r.topic}</Link>}
              {r.topic_source === "human" && <span className="text-xs muted">placed by a teammate</span>}
            </div>
          )}
          <div className={s.meta}>
            {r.app_version && <span>{r.platform ? `${PLATFORM_LABEL[r.platform] ?? r.platform} ` : ""}{r.app_version}</span>}
            {r.device && <span>{r.device}</span>}
            {r.os_version && <span>{r.os_version}</span>}
            {r.lang && <span>{langLabel(r.lang)}</span>}
            {r.country && <span>{r.country}</span>}
            {r.account && <span>{r.account}</span>}
            {r.author && <span>{r.author}</span>}
            {r.short_id && <Link href={`/thread/${r.short_id}`}>{r.short_id}</Link>}
            {r.url && <a href={r.url} target="_blank" rel="noreferrer noopener">Open in {sourceLabel(r.kind)}</a>}
          </div>
        </div>
      ); })}
    </div>
  );
}
