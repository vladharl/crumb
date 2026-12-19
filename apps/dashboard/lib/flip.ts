"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * FLIP for a list whose items move between renders. Call the returned
 * `snapshot()` right before the state change that moves them; after the
 * commit, each `[data-flip]` element inside `root` that moved glides from
 * where it was on screen to where it is now. Where it was is read on screen,
 * so a glide that is interrupted picks up from where the item is, not from
 * where it was headed.
 *
 * Only a snapshot arms it, so a re-render for any other reason (a refresh, a
 * resize) moves nothing. Reduced motion skips the glide.
 */
export function useFlip(root: RefObject<HTMLElement | null>, opts: { duration?: number } = {}) {
  const snap = useRef<Map<string, { x: number; y: number }> | null>(null);
  const duration = opts.duration ?? 200;

  useLayoutEffect(() => {
    const from = snap.current;
    const el = root.current;
    if (!from || !el) return;
    snap.current = null;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    el.querySelectorAll<HTMLElement>("[data-flip]").forEach(node => {
      const was = from.get(node.dataset.flip!);
      if (!was) return;
      // Drop the glide still running, so the node is measured where it sits.
      for (const a of node.getAnimations()) if (a.id === "flip") a.cancel();
      const r = node.getBoundingClientRect();
      const dx = was.x - r.left;
      const dy = was.y - r.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
      const a = node.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }],
        { duration, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
      a.id = "flip";
    });
  });

  return function snapshot() {
    const el = root.current;
    if (!el) return;
    const m = new Map<string, { x: number; y: number }>();
    el.querySelectorAll<HTMLElement>("[data-flip]").forEach(node => {
      const r = node.getBoundingClientRect();
      m.set(node.dataset.flip!, { x: r.left, y: r.top });
    });
    snap.current = m;
  };
}
