"use client";

import { useEffect, useRef, type RefObject } from "react";

/*
 * Drag a bottom sheet down to close it. A drag starts on the sheet's
 * [data-sheet-handle] parts (the grabber and the header), never on a button.
 * The sheet follows the finger down; up, it barely gives. Let go past a
 * quarter of its height or with a downward flick and it slides off, then
 * onClose runs. Otherwise it springs back. The scrim fades with the drag.
 */
const FLICK = 0.5; // px/ms

export function useSheetDrag(panel: RefObject<HTMLElement | null>, opts: {
  enabled: boolean;
  onClose: () => void;
  scrim?: RefObject<HTMLElement | null>;
}) {
  const ref = useRef(opts);
  ref.current = opts;

  useEffect(() => {
    const el = panel.current;
    if (!el || !opts.enabled) return;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

    const onDown = (e: PointerEvent) => {
      if (!e.isPrimary || (e.pointerType === "mouse" && e.button !== 0)) return;
      const t = e.target as HTMLElement;
      if (!t.closest("[data-sheet-handle]") || t.closest("button, input, a, label")) return;
      const y0 = e.clientY;
      const h = el.getBoundingClientRect().height;
      const scrim = ref.current.scrim?.current ?? null;
      let dy = 0;
      let v = 0;
      let lastY = y0;
      let lastT = e.timeStamp;
      el.style.transition = "none";
      el.style.animation = "none";
      if (scrim) { scrim.style.transition = "none"; scrim.style.animation = "none"; }

      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== e.pointerId) return;
        const raw = ev.clientY - y0;
        dy = raw > 0 ? raw : raw / 5;
        const dt = Math.max(1, ev.timeStamp - lastT);
        v = 0.8 * ((ev.clientY - lastY) / dt) + 0.2 * v;
        lastY = ev.clientY;
        lastT = ev.timeStamp;
        el.style.transform = `translateY(${dy}px)`;
        if (scrim) scrim.style.opacity = String(Math.max(0, 1 - Math.max(0, dy) / h));
      };
      const onUp = (ev: PointerEvent) => {
        if (ev.pointerId !== e.pointerId) return;
        done();
        const close = dy > h / 4 || (v > FLICK && dy > 16);
        const ease = "cubic-bezier(0.22, 1, 0.36, 1)";
        if (close) {
          if (reduce) { ref.current.onClose(); return; }
          el.style.transition = `transform 200ms ${ease}`;
          el.style.transform = "translateY(100%)";
          if (scrim) { scrim.style.transition = `opacity 200ms ${ease}`; scrim.style.opacity = "0"; }
          window.setTimeout(() => ref.current.onClose(), 200);
        } else {
          el.style.transition = reduce ? "none" : `transform 260ms ${ease}`;
          el.style.transform = "";
          if (scrim) { scrim.style.transition = reduce ? "none" : `opacity 260ms ${ease}`; scrim.style.opacity = ""; }
        }
      };
      const done = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    };

    el.addEventListener("pointerdown", onDown);
    return () => el.removeEventListener("pointerdown", onDown);
  }, [panel, opts.enabled]);
}
