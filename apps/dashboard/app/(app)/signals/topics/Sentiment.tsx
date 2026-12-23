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
/** Color says good or bad news: more of a negative topic is red, more praise is green. */
export function Change({ cur, prev, significant, noBefore, sentiment }: { cur: number; prev: number; significant: boolean; noBefore?: boolean; sentiment?: number | null }) {
  const mood = sentiment == null ? 0 : sentiment <= -0.25 ? -1 : sentiment >= 0.25 ? 1 : 0;
  const tone = (rising: boolean) => mood === 0 ? s.flat : (rising ? mood < 0 : mood > 0) ? s.up : s.down;
  if (noBefore || (!prev && !cur)) return <span className={s.flat} title={noBefore ? "No feedback in the period before" : undefined}>—</span>;
  if (!prev) return <span className={significant ? tone(true) : s.flat}>new</span>;
  const pct = Math.round(((cur - prev) / prev) * 100);
  const cls = !significant || pct === 0 ? s.flat : tone(pct > 0);
  return <span className={cls} title={significant ? "More than chance would explain" : "Within what chance would explain"}>{pct > 0 ? "+" : pct < 0 ? "−" : ""}{Math.abs(pct)}%{significant ? " •" : ""}</span>;
}
