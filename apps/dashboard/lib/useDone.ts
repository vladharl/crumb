"use client";

import { useEffect, useRef, useState } from "react";

/**
 * True for a moment after long work ends well: `busy` went from true to false
 * while `failed` stayed false. A busy button shows a check for that moment
 * (data-done), so success is felt, not inferred. Failure shows its own message
 * instead, so it gets no check.
 */
export function useDone(busy: boolean, failed: boolean, ms = 900): boolean {
  const was = useRef(busy);
  const [done, setDone] = useState(false);
  useEffect(() => {
    const ended = was.current && !busy;
    was.current = busy;
    if (busy) { setDone(false); return; }
    if (!ended || failed) return;
    setDone(true);
    const t = window.setTimeout(() => setDone(false), ms);
    return () => window.clearTimeout(t);
  }, [busy, failed, ms]);
  return done;
}
