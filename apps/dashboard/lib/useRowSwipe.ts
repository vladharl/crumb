"use client";

import { useEffect, useRef, type RefObject } from "react";
import { tick } from "@/lib/haptics";

/*
 * Swipe and long-press on list rows, for touch only.
 *
 * Swipe right past THRESHOLD (or flick) runs onRight; swipe left runs onLeft.
 * The row follows the finger, an action strip shows under it, and past the
 * threshold the strip's label grows to say "let go now". Beyond that the row
 * pulls harder (rubber band), then springs home on release.
 *
 * Press and hold LONG_MS without moving runs onLongPress, and the click that
 * ends the hold doesn't open the row.
 *
 * It listens on `root` and acts on its `rowSelector` children, which carry
 * data-row-id. Vertical moves stay page scrolls: a swipe starts only when the
 * finger goes sideways first. Rows need `touch-action: pan-y`.
 */

const THRESHOLD = 84;
const FLICK = 0.6; // px/ms
const LONG_MS = 450;
const SLOP = 10;
const HOME_MS = 260;

type Side = { label: string; tone: "accent" | "amber" };

export function useRowSwipe(root: RefObject<HTMLElement | null>, opts: {
  enabled: boolean;
  rowSelector: string;
  canSwipe: (id: string) => boolean;
  right: Side;
  left: Side;
  onRight: (id: string, row: HTMLElement) => void;
  onLeft: (id: string, row: HTMLElement) => void;
  onLongPress: (id: string, row: HTMLElement) => void;
}) {
  const { enabled } = opts;
  const ref = useRef(opts);
  ref.current = opts;

  useEffect(() => {
    const el = root.current;
    if (!el || !enabled) return;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

    const onDown = (e: PointerEvent) => {
      const latest = ref.current;
      if (e.pointerType !== "touch" || !e.isPrimary) return;
      const found = (e.target as HTMLElement).closest<HTMLElement>(latest.rowSelector);
      if (!found || !el.contains(found)) return;
      const row: HTMLElement = found;
      if ((e.target as HTMLElement).closest("button, input, label, select, textarea, [data-no-swipe]")) return;
      const id = row.dataset.rowId;
      if (!id) return;
      const swipeable = latest.canSwipe(id);
      const x0 = e.clientX;
      const y0 = e.clientY;
      let mode: "wait" | "swipe" | "done" = "wait";
      let dx = 0;
      let lastX = x0;
      let lastT = e.timeStamp;
      let vx = 0;
      let armed = false;
      let layer: HTMLDivElement | null = null;

      // The tap's mouse events that follow a hold or swipe must neither open
      // the row nor close the menu it just opened.
      // A hold's guard lasts until the finger lifts, then a beat more.
      const guardClick = (untilUp = false) => {
        const stop = (ev: MouseEvent) => { ev.preventDefault(); ev.stopPropagation(); };
        const kinds = ["mousedown", "mouseup", "click"] as const;
        for (const k of kinds) window.addEventListener(k, stop, true);
        const release = () => window.setTimeout(() => { for (const k of kinds) window.removeEventListener(k, stop, true); }, 400);
        if (!untilUp) { release(); return; }
        const up = () => { window.removeEventListener("pointerup", up, true); window.removeEventListener("pointercancel", up, true); release(); };
        window.addEventListener("pointerup", up, true);
        window.addEventListener("pointercancel", up, true);
      };

      const hold = window.setTimeout(() => {
        if (mode !== "wait") return;
        mode = "done";
        cleanup();
        tick();
        guardClick(true);
        latest.onLongPress(id, row);
      }, LONG_MS);

      const makeLayer = () => {
        const parent = row.parentElement!;
        if (getComputedStyle(parent).position === "static") parent.style.position = "relative";
        layer = document.createElement("div");
        layer.className = "swipe-under";
        layer.setAttribute("aria-hidden", "true");
        layer.style.top = `${row.offsetTop}px`;
        layer.style.height = `${row.offsetHeight}px`;
        const mk = (side: "left" | "right", s: Side) => {
          const span = document.createElement("span");
          span.className = `swipe-act swipe-${side} tone-${s.tone}`;
          span.textContent = s.label;
          return span;
        };
        layer.append(mk("right", latest.right), mk("left", latest.left));
        parent.insertBefore(layer, row);
        row.classList.add("swiping");
      };

      const paint = () => {
        // Past the threshold the row pulls harder: a third of the finger's travel.
        const over = Math.max(0, Math.abs(dx) - THRESHOLD);
        const shown = Math.sign(dx) * (Math.min(Math.abs(dx), THRESHOLD) + over / 3);
        row.style.transform = `translateX(${shown}px)`;
        if (layer) {
          layer.dataset.side = dx > 0 ? "right" : "left";
          const nowArmed = Math.abs(dx) >= THRESHOLD;
          if (nowArmed !== armed) { armed = nowArmed; if (armed) tick(6); }
          layer.toggleAttribute("data-armed", armed);
        }
      };

      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== e.pointerId) return;
        const mx = ev.clientX - x0;
        const my = ev.clientY - y0;
        if (mode === "wait") {
          if (Math.hypot(mx, my) < SLOP) return;
          window.clearTimeout(hold);
          if (!swipeable || Math.abs(mx) < Math.abs(my) * 1.5) { mode = "done"; cleanup(); return; } // a scroll
          mode = "swipe";
          makeLayer();
        }
        if (mode !== "swipe") return;
        const dt = Math.max(1, ev.timeStamp - lastT);
        vx = 0.8 * ((ev.clientX - lastX) / dt) + 0.2 * vx;
        lastX = ev.clientX;
        lastT = ev.timeStamp;
        dx = mx;
        paint();
      };

      const onUp = (ev: PointerEvent) => {
        if (ev.pointerId !== e.pointerId) return;
        window.clearTimeout(hold);
        if (mode !== "swipe") { cleanup(); return; }
        const fire = Math.abs(dx) >= THRESHOLD || (Math.abs(vx) > FLICK && Math.abs(dx) > 24 && Math.sign(vx) === Math.sign(dx));
        const dir = dx > 0 ? "right" : "left";
        settle();
        guardClick();
        if (fire) {
          if (!armed) tick(6);
          // Once the row is home, so what opens is placed against the row where it sits.
          window.setTimeout(() => {
            if (dir === "right") latest.onRight(id, row); else latest.onLeft(id, row);
          }, reduce ? 0 : HOME_MS);
        }
      };

      const onCancel = () => { window.clearTimeout(hold); if (mode === "swipe") settle(); else cleanup(); };

      const settle = () => {
        mode = "done";
        cleanup();
        const l = layer;
        if (reduce) {
          row.style.transform = "";
          row.classList.remove("swiping");
          l?.remove();
          return;
        }
        row.classList.add("swipe-home");
        row.style.transform = "";
        window.setTimeout(() => {
          row.classList.remove("swipe-home", "swiping");
          l?.remove();
        }, HOME_MS);
      };

      function cleanup() {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        row.removeEventListener("contextmenu", onMenu);
      }
      // Android's long-press menu: the hold wins.
      const onMenu = (ev: Event) => ev.preventDefault();

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      row.addEventListener("contextmenu", onMenu);
    };

    el.addEventListener("pointerdown", onDown);
    return () => el.removeEventListener("pointerdown", onDown);
  }, [root, enabled]);
}
