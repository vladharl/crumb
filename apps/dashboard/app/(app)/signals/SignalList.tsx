import Link from "next/link";
import { Pill } from "@crumb/ui";
import type { SignalRow } from "@/lib/signals/query";
import { sourceLabel } from "@/lib/signals/types";
import { PLATFORM_LABEL, langLabel } from "@/lib/signals/scope";
import { gmailTime } from "@/lib/timefmt";
import s from "./signals.module.css";

export function Stars({ n }: { n: number }) {
  return (
    <span className={s.stars} aria-label={`${n} of 5 stars`}>
      {"★".repeat(n)}<span className={s.starsOff}>{"★".repeat(5 - n)}</span>
    </span>
  );
}

export function SignalList({ rows }: { rows: SignalRow[] }) {
  return (
    <div className={s.list}>
      {rows.map(r => (
        <div key={r.id} className={s.row}>
          <div className={s.rowHead}>
            <span>{sourceLabel(r.kind)}</span>
            {r.rating != null && <Stars n={r.rating} />}
            {r.channel === "beta" && <Pill variant="amber">Beta</Pill>}
            <span>{gmailTime(new Date(r.occurred_at))}</span>
          </div>
          {r.title && <div className={s.rowTitle}>{r.title}</div>}
          <div className={s.rowBody}>{r.body}</div>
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
      ))}
    </div>
  );
}
