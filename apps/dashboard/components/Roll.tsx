"use client";

import { useEffect, useRef, useState } from "react";

/**
 * A number that rolls when it changes: the old value slides out and the new
 * one slides in, up when it grows and down when it shrinks, so a count that
 * moves after an action is seen to move. The first render doesn't roll.
 * Tabular figures keep the width steady. Screen readers read the new value only.
 */
export function Roll({ value }: { value: number }) {
  const last = useRef(value);
  const [out, setOut] = useState<{ value: number; dir: 1 | -1 } | null>(null);

  useEffect(() => {
    if (value === last.current) return;
    setOut({ value: last.current, dir: value > last.current ? 1 : -1 });
    last.current = value;
    const t = window.setTimeout(() => setOut(null), 240);
    return () => window.clearTimeout(t);
  }, [value]);

  return (
    <span className="roll" data-dir={out?.dir === -1 ? "down" : "up"}>
      {out && <span className="roll-out" aria-hidden="true">{out.value}</span>}
      <span key={value} className={out ? "roll-in" : undefined}>{value}</span>
    </span>
  );
}
