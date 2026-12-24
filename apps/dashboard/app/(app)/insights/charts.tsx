"use client";

import Link from "next/link";
import { createPortal } from "react-dom";
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import s from "./insights.module.css";

// The page's charts. Each draws in HTML or a small SVG, works by touch
// (tap a point or bar to see it, tap its link to open the requests), and can
// show its numbers as a table instead.

/** A small raised "i" that shows a definition on hover, keyboard focus or tap.
 *  A tap also enters and focuses the button, so those two leave touch alone:
 *  otherwise the tap's click would close what they had just opened. */
export function Info({ children, label = "What this means" }: { children: ReactNode; label?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const off = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const shut = () => setOpen(false);
    document.addEventListener("pointerdown", off);
    window.addEventListener("scroll", shut, true);
    return () => { document.removeEventListener("pointerdown", off); window.removeEventListener("scroll", shut, true); };
  }, [open]);
  // On top of the page, so no card or table cuts it off, and inside the window.
  useLayoutEffect(() => {
    if (!open || !ref.current || !tip.current) return;
    const at = ref.current.getBoundingClientRect(), box = tip.current.getBoundingClientRect(), edge = 8, gap = 6;
    const wide = document.documentElement.clientWidth;
    const left = Math.max(edge, Math.min(at.left + at.width / 2 - box.width / 2, wide - box.width - edge));
    const top = at.bottom + gap + box.height > window.innerHeight - edge ? at.top - gap - box.height : at.bottom + gap;
    Object.assign(tip.current.style, { left: `${left}px`, top: `${top}px` });
  }, [open]);
  return (
    <span ref={ref} className={s.info} onPointerEnter={e => { if (e.pointerType === "mouse") setOpen(true); }} onPointerLeave={e => { if (e.pointerType === "mouse") setOpen(false); }}>
      <button type="button" className={s.infoBtn} aria-label={label} aria-expanded={open} aria-describedby={open ? id : undefined}
        onClick={() => setOpen(o => !o)} onFocus={e => { if (e.currentTarget.matches(":focus-visible")) setOpen(true); }} onBlur={() => setOpen(false)}
        onKeyDown={e => { if (e.key === "Escape") setOpen(false); }}>i</button>
      {open && createPortal(<span ref={tip} role="tooltip" id={id} className={s.infoTip}>{children}</span>, document.body)}
    </span>
  );
}

/** A chart with a "Table" switch that shows the same numbers as a table. */
export function ChartOrTable({ chart, head, rows, label }: { chart: ReactNode; head: string[]; rows: Array<Array<ReactNode>>; label: string }) {
  const [table, setTable] = useState(false);
  return (
    <div className={s.cot}>
      <div className={s.cotBar}>
        <button type="button" className={s.linkBtn} aria-pressed={table} onClick={() => setTable(t => !t)}>
          {table ? "Show chart" : "Show table"}
        </button>
      </div>
      {table ? (
        <div className={s.tableWrap}>
          <table className={s.table} aria-label={label}>
            <thead><tr>{head.map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
            <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
          </table>
        </div>
      ) : chart}
    </div>
  );
}

/** A tiny trend line for a KPI tile. Lower can be better (`goodDown`). */
export function Spark({ values, goodDown = false }: { values: number[]; goodDown?: boolean }) {
  if (values.length < 2 || values.every(v => v === 0)) return null;
  const w = 80, h = 24, max = Math.max(...values), min = Math.min(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * w},${h - 2 - ((v - min) / span) * (h - 4)}`).join(" ");
  const first = values.find(v => v > 0) ?? 0, last = values[values.length - 1];
  const up = last > first;
  const good = goodDown ? !up : up;
  return (
    <svg className={s.spark} viewBox={`0 0 ${w} ${h}`} width={w} height={h} aria-hidden>
      <polyline points={pts} fill="none" stroke={last === first ? "var(--brown-50)" : good ? "var(--green)" : "var(--rust)"} strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

export type TrendPoint = {
  label: string;
  total: number;
  parts: Array<{ key: string; label: string; n: number; color: string }>;
  top: Array<{ shortId: string; title: string }>;
  href: string;
};

/**
 * Requests over time as columns, stacked when split. Hover or tap a column
 * to see its count and top requests, with a link to all of them. The details
 * stay when the pointer leaves, and sit under their column, so the way down to
 * the link crosses no other column.
 */
export function TrendBars({ points, legend }: { points: TrendPoint[]; legend: Array<{ label: string; color: string }> }) {
  const [at, setAt] = useState<number | null>(null);
  const max = Math.max(1, ...points.map(p => p.total));
  const peak = points.reduce((m, p, i) => (p.total > points[m].total ? i : m), 0);
  const labelEvery = Math.max(1, Math.ceil(points.length / 6));
  const p = at != null ? points[at] : null;
  // Which edge of the chart the details hang from, and how far in.
  const side = at != null && at >= points.length / 2 ? "right" : "left";
  const inset = at == null ? 0 : (side === "right" ? points.length - 1 - at : at) / points.length;
  return (
    <div className={s.trend}>
      {legend.length > 1 && (
        <div className={s.legend}>{legend.map(l => <span key={l.label}><i style={{ background: l.color }} />{l.label}</span>)}</div>
      )}
      <div className={s.trendPlot}>
        <span className={s.trendMax}>{max}</span>
        {points.map((pt, i) => (
          <button key={i} type="button" className={`${s.col} ${at === i ? s.colOn : ""}`}
            aria-label={`${pt.label}: ${pt.total} requests`}
            onMouseEnter={() => setAt(i)} onFocus={() => setAt(i)} onClick={() => setAt(i)}>
            <span className={s.colStack} style={{ height: `${(pt.total / max) * 100}%` }}>
              {pt.parts.filter(x => x.n > 0).map(x => <span key={x.key} style={{ flexGrow: x.n, background: x.color }} />)}
            </span>
            {i === peak && pt.total > 0 && <span className={s.colPeak}>{pt.total}</span>}
          </button>
        ))}
      </div>
      <div className={s.trendAxis}>
        {points.map((pt, i) => <span key={i}>{(points.length - 1 - i) % labelEvery === 0 ? pt.label : ""}</span>)}
      </div>
      <div className={`${s.trendTip} ${side === "right" ? s.tipRight : ""}`} style={{ "--tip-inset": `${inset * 100}%` } as CSSProperties} aria-live="polite">
        {p ? (
          <>
            <span className="fw-med">{p.label} · {p.total} {p.total === 1 ? "request" : "requests"}</span>
            {p.parts.length > 1 && <span className="muted"> · {p.parts.filter(x => x.n).map(x => `${x.label} ${x.n}`).join(", ")}</span>}
            {p.top.length > 0 && <span className={s.tipTop}>Top: {p.top.map(t => t.title).join(", ")}</span>}
            {p.total > 0 && <Link href={p.href} className={s.tipLink}>See these requests</Link>}
          </>
        ) : <span className="muted">Point at a column, or tap it, to see that period.</span>}
      </div>
    </div>
  );
}

/** A line for values that can be missing (sentiment), with a zero line. */
export function LineChart({ points, min = -1, max = 1, label }: { points: Array<{ label: string; v: number | null }>; min?: number; max?: number; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth || 600));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const h = 120, pad = 8;
  const x = (i: number) => pad + (points.length <= 1 ? 0 : (i / (points.length - 1)) * (w - 2 * pad));
  const y = (v: number) => pad + (1 - (v - min) / (max - min)) * (h - 2 * pad);
  let d = "";
  points.forEach((p, i) => { if (p.v == null) return; d += `${d && points[i - 1]?.v != null ? "L" : "M"}${x(i).toFixed(1)},${y(p.v).toFixed(1)} `; });
  return (
    <div ref={ref} className={s.line}>
      <svg width={w} height={h} role="img" aria-label={label}>
        <line x1={pad} x2={w - pad} y1={y(0)} y2={y(0)} stroke="var(--hair-strong)" strokeDasharray="3 4" />
        <path d={d} fill="none" stroke="var(--accent)" strokeWidth="2" />
        {points.map((p, i) => p.v == null ? null : <circle key={i} cx={x(i)} cy={y(p.v)} r="3" fill="var(--accent)"><title>{`${p.label}: ${p.v.toFixed(2)}`}</title></circle>)}
      </svg>
      <div className={s.trendAxis}>{points.map((p, i) => <span key={i}>{i === 0 || i === points.length - 1 ? p.label : ""}</span>)}</div>
    </div>
  );
}
