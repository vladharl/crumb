import s from "./topics.module.css";

/** -1..1 as a bar from the middle: red to the left, green to the right. */
export function Sentiment({ v }: { v: number | null }) {
  if (v == null) return <span className="text-xs muted">no read yet</span>;
  const w = Math.min(50, Math.abs(v) * 50);
  return (
    <span className={s.sentWrap} title={`Sentiment ${v.toFixed(2)} on a scale of -1 to 1`}>
      <span className={s.sentBar}>
        <span className={`${s.sentFill} ${v < 0 ? s.sentNeg : s.sentPos}`} style={v < 0 ? { right: "50%", width: `${w}%` } : { left: "50%", width: `${w}%` }} />
        <span className={s.sentMid} />
      </span>
      <span className={s.sentVal}>{v > 0 ? "+" : ""}{v.toFixed(2)}</span>
    </span>
  );
}

/** `noBefore`: nothing at all came in the period before, so a change means nothing. */
export function Change({ cur, prev, significant, noBefore }: { cur: number; prev: number; significant: boolean; noBefore?: boolean }) {
  if (noBefore || (!prev && !cur)) return <span className={s.flat} title={noBefore ? "No signals in the period before" : undefined}>—</span>;
  if (!prev) return <span className={significant ? s.up : s.flat}>new</span>;
  const pct = Math.round(((cur - prev) / prev) * 100);
  const cls = !significant || pct === 0 ? s.flat : pct > 0 ? s.up : s.down;
  return <span className={cls} title={significant ? "More than chance would explain" : "Within what chance would explain"}>{pct > 0 ? "+" : pct < 0 ? "−" : ""}{Math.abs(pct)}%{significant ? " •" : ""}</span>;
}
