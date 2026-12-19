"use client";

import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import s from "./areas.module.css";

type Box = { x: number; y: number };

/**
 * Glides the map's nodes to their new places when the map changes under
 * them: a filter that drops a few areas, a new size measure that widens a
 * label, or the detail panel that narrows the map. Each `[data-flip]` node
 * keeps its place from the last render; after the next one it slides from there to where it is now. New nodes use their own
 * entrance. Reduced motion skips the glide.
 */
export function FlipStage({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const last = useRef<Map<string, Box>>(new Map());

  const gliding = () => !!ref.current?.getAnimations({ subtree: true }).some((a) => a.id === "flip" && a.playState === "running");
  const measure = () => {
    const root = ref.current;
    const m = new Map<string, Box>();
    if (!root) return m;
    const o = root.getBoundingClientRect();
    root.querySelectorAll<HTMLElement>("[data-flip]").forEach((el) => {
      for (const a of el.getAnimations()) if (a.id === "flip") a.cancel();
      const r = el.getBoundingClientRect();
      m.set(el.dataset.flip!, { x: r.left - o.left, y: r.top - o.top });
    });
    return m;
  };

  // After each render: glide what moved, then remember where everything is.
  useLayoutEffect(() => {
    const root = ref.current;
    const was = last.current;
    const now = measure();
    last.current = now;
    if (!root || !was.size || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    root.querySelectorAll<HTMLElement>("[data-flip]").forEach((el) => {
      const a = was.get(el.dataset.flip!), b = now.get(el.dataset.flip!);
      if (!a || !b) return;
      const dx = a.x - b.x, dy = a.y - b.y;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
      const anim = el.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }],
        { duration: 420, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
      anim.id = "flip";
    });
  });

  // A resize or scroll moves nodes without a render: take their places again.
  useEffect(() => {
    let t = 0;
    const again = () => {
      window.clearTimeout(t);
      t = window.setTimeout(() => { if (gliding()) again(); else last.current = measure(); }, 120);
    };
    window.addEventListener("resize", again);
    window.addEventListener("scroll", again, true);
    return () => { window.removeEventListener("resize", again); window.removeEventListener("scroll", again, true); window.clearTimeout(t); };
  }, []);

  return <div ref={ref} className={s.flipStage}>{children}</div>;
}

/**
 * Switch the map's view (Tree, Org chart, Radial) inside the browser's view
 * transition, so nodes that are in both views travel from one place to the
 * other and the rest cross-fades. Without the API, or with reduced motion,
 * it is a plain navigation. The "after" picture waits for the new view to
 * be in the page, on a timer (rendering pauses during the hold, so no rAF),
 * capped so a slow load never freezes the old view.
 */
export function switchView(push: () => void, view: string) {
  const doc = document as Document & { startViewTransition?: (cb: () => Promise<void>) => { finished: Promise<void> } };
  if (typeof doc.startViewTransition !== "function" || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    push();
    return;
  }
  const root = document.documentElement;
  root.dataset.vtMap = "";
  const t = doc.startViewTransition(() => {
    push();
    return new Promise<void>((resolve) => {
      const done = () => { clearInterval(poll); clearTimeout(cap); resolve(); };
      const poll = setInterval(() => { if (document.querySelector(`[data-view="${view}"]`)) done(); }, 24);
      const cap = setTimeout(done, 600);
    });
  });
  void t.finished.finally(() => {
    // The new view's entrance stood down during the morph. Keep it off on
    // what is already on screen, or clearing the flag would replay it.
    document.querySelectorAll<HTMLElement>(`[data-view="${view}"], [data-view="${view}"] [data-flip]`).forEach((el) => { el.style.animation = "none"; });
    delete root.dataset.vtMap;
  });
}
