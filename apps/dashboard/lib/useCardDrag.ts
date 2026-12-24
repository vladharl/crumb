"use client";

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { tick } from "@/lib/haptics";

/*
 * Drag a card between lanes, by mouse, touch or keyboard.
 *
 * Markup it reads, inside `root`:
 *   [data-lane="<key>"]   a drop zone, position: relative; add data-lane-grid
 *                         when its cards wrap in a grid (it then takes the
 *                         card at its start).
 *   [data-card="<id>"]    a card in a lane, a direct child of it.
 *   [data-grip]           optional, a handle in a card (give it touch-action:
 *                         none): touch drags from it at once, without the hold.
 *   [data-slot]           where the dragged card will land (the board renders it).
 *
 * Mouse and pen pick a card up after a 5px move. Touch picks it up after a
 * 250ms press and hold, so a swipe still scrolls the page. While a card is
 * up, it follows the pointer in a ghost the board renders at `ghost`, and the
 * page scrolls when the pointer nears its top or bottom edge. On release the
 * ghost glides into the slot, then `onDrop` commits.
 *
 * Keyboard: Space on a card picks it up, the arrows move it (up and down in a
 * lane, left and right across lanes), Space or Enter drops it, Escape puts it
 * back. The board shows the card itself in the slot while it's up.
 */

export type Drag<K extends string> = {
  id: string;
  mode: "pointer" | "keys";
  lane: K;
  index: number;
  /** Where it was picked up, for Escape. */
  from: { lane: K; index: number };
  height: number;
};

export type Ghost = { left: number; top: number; width: number };

const HOLD_MS = 250;
const SLOP_TOUCH = 8;
const SLOP_MOUSE = 5;
const EDGE = 72;
const MAX_SPEED = 16;
const SETTLE_MS = 180;

const NO_DRAG = "button, input, select, textarea, label, [data-no-drag]";

function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let n = el?.parentElement; n; n = n.parentElement) {
    const oy = getComputedStyle(n).overflowY;
    if ((oy === "auto" || oy === "scroll") && n.scrollHeight > n.clientHeight) return n;
  }
  return null;
}

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function useCardDrag<K extends string>({ root, lanes, canDrop, onDrop, beforeMove, say }: {
  root: RefObject<HTMLElement | null>;
  /** Lane order, for the left and right arrows. */
  lanes: readonly K[];
  canDrop: (lane: K) => boolean;
  onDrop: (id: string, lane: K, index: number) => void;
  /** Called right before the slot moves (a FLIP snapshot). */
  beforeMove?: () => void;
  /** Screen reader announcements. */
  say?: (text: string) => void;
}) {
  const [drag, setDrag] = useState<Drag<K> | null>(null);
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const dragRef = useRef(drag);
  dragRef.current = drag;
  const ghostEl = useRef<HTMLDivElement | null>(null);
  const cleanup = useRef<(() => void) | null>(null);

  useEffect(() => () => cleanup.current?.(), []);

  const laneEl = (lane: K) => root.current?.querySelector<HTMLElement>(`[data-lane="${lane}"]`) ?? null;
  const cardsIn = (lane: K, except: string) =>
    Array.from(laneEl(lane)?.querySelectorAll<HTMLElement>(":scope > [data-card]") ?? []).filter(c => c.dataset.card !== except);

  function moveTo(lane: K, index: number) {
    const d = dragRef.current;
    if (!d || (d.lane === lane && d.index === index)) return;
    beforeMove?.();
    const next = { ...d, lane, index };
    dragRef.current = next;
    setDrag(next);
  }

  // The lane and slot under a point, or null off every lane.
  function hit(x: number, y: number, id: string): { lane: K; index: number } | null {
    const el = root.current;
    if (!el) return null;
    for (const node of Array.from(el.querySelectorAll<HTMLElement>("[data-lane]"))) {
      const lane = node.dataset.lane as K;
      if (!canDrop(lane)) continue;
      const r = node.getBoundingClientRect();
      if (x < r.left - 8 || x > r.right + 8 || y < r.top - 8 || y > r.bottom + 8) continue;
      if (node.hasAttribute("data-lane-grid")) return { lane, index: 0 };
      // offsetTop ignores the FLIP transforms in flight, so the slot doesn't
      // jitter while the cards glide.
      const yIn = y - r.top;
      const index = cardsIn(lane, id).filter(c => c.offsetTop + c.offsetHeight / 2 < yIn).length;
      return { lane, index };
    }
    return null;
  }

  function end(commit: boolean) {
    const d = dragRef.current;
    cleanup.current?.();
    cleanup.current = null;
    if (!d) return;
    const finish = () => {
      setGhost(null);
      dragRef.current = null;
      setDrag(null);
      document.documentElement.classList.remove("card-dragging");
      if (commit && (d.lane !== d.from.lane || d.index !== d.from.index)) {
        tick();
        onDrop(d.id, d.lane, d.index);
      }
    };
    const g = ghostEl.current;
    const slot = root.current?.querySelector<HTMLElement>("[data-slot]");
    if (!commit && (d.lane !== d.from.lane || d.index !== d.from.index)) {
      // Back where it came from first, so the ghost settles into its old place.
      moveTo(d.from.lane, d.from.index);
    }
    if (!g || reduced()) { finish(); return; }
    requestAnimationFrame(() => {
      const target = root.current?.querySelector<HTMLElement>("[data-slot]") ?? slot;
      if (!target) { finish(); return; }
      const t = target.getBoundingClientRect();
      const base = { left: parseFloat(g.style.left), top: parseFloat(g.style.top) };
      g.classList.add("settling");
      g.style.transform = `translate(${t.left - base.left}px, ${t.top - base.top}px)`;
      window.setTimeout(finish, SETTLE_MS);
    });
  }

  function start(id: string, lane: K, card: HTMLElement, x: number, y: number, pointerType: string) {
    const r = card.getBoundingClientRect();
    const index = cardsIn(lane, "").findIndex(c => c.dataset.card === id);
    const d: Drag<K> = { id, mode: "pointer", lane, index: Math.max(0, index), from: { lane, index: Math.max(0, index) }, height: r.height };
    dragRef.current = d;
    beforeMove?.();
    setDrag(d);
    setGhost({ left: r.left, top: r.top, width: r.width });
    document.documentElement.classList.add("card-dragging");
    tick();

    const startX = x;
    const startY = y;
    let lastX = x;
    let lastY = y;
    let raf = 0;
    const scroller = scrollParent(root.current);

    const follow = () => {
      const g = ghostEl.current;
      if (g) g.style.transform = `translate(${lastX - startX}px, ${lastY - startY}px)`;
      const t = hit(lastX, lastY, id);
      if (t) moveTo(t.lane, t.index);
    };

    // Edge scroll: faster the closer the pointer is to the edge.
    const loop = () => {
      const top = scroller ? scroller.getBoundingClientRect().top : 0;
      const bottom = scroller ? scroller.getBoundingClientRect().bottom : window.innerHeight;
      let dy = 0;
      if (lastY < top + EDGE) dy = -MAX_SPEED * Math.min(1, (top + EDGE - lastY) / EDGE);
      else if (lastY > bottom - EDGE) dy = MAX_SPEED * Math.min(1, (lastY - (bottom - EDGE)) / EDGE);
      if (dy) {
        if (scroller) scroller.scrollTop += dy; else window.scrollBy(0, dy);
        follow();
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== pointerType) return;
      lastX = e.clientX;
      lastY = e.clientY;
      follow();
    };
    const onUp = (e: PointerEvent) => { if (e.pointerType === pointerType) end(true); };
    const onCancel = () => end(false);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); end(false); } };
    // Touch: hold the page still while a card is up.
    const onTouchMove = (e: TouchEvent) => { if (e.cancelable) e.preventDefault(); };
    // The click that ends a drag must not open the card.
    const onClick = (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("click", onClick, true);
    cleanup.current = () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("touchmove", onTouchMove);
      // The click lands right after pointerup: drop the guard a beat later.
      window.setTimeout(() => window.removeEventListener("click", onClick, true), 0);
    };
  }

  function onPointerDown(e: ReactPointerEvent<HTMLElement>, id: string, lane: K) {
    if (dragRef.current || !e.isPrimary) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if ((e.target as HTMLElement).closest(NO_DRAG)) return;
    const card = e.currentTarget;
    const pointerType = e.pointerType;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const touch = pointerType === "touch" && !(e.target as HTMLElement).closest("[data-grip]");
    let timer = 0;

    const stop = () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      card.removeEventListener("contextmenu", onMenu);
    };
    const go = (x: number, y: number) => { stop(); start(id, lane, card, x, y, pointerType); };
    const onMove = (ev: PointerEvent) => {
      const dist = Math.hypot(ev.clientX - x0, ev.clientY - y0);
      if (touch) { if (dist > SLOP_TOUCH) stop(); return; } // a scroll, not a hold
      if (dist > SLOP_MOUSE) go(ev.clientX, ev.clientY);
    };
    // Android opens a context menu on a long press: the hold wins.
    const onMenu = (ev: Event) => ev.preventDefault();

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    card.addEventListener("contextmenu", onMenu);
    if (touch) timer = window.setTimeout(() => go(x0, y0), HOLD_MS);
  }

  function onKeyDown(e: ReactKeyboardEvent<HTMLElement>, id: string, lane: K, name: string, laneLabel: (k: K) => string) {
    const d = dragRef.current;
    if (!d) {
      if (e.key !== " ") return;
      e.preventDefault();
      const index = Math.max(0, cardsIn(lane, "").findIndex(c => c.dataset.card === id));
      const next: Drag<K> = { id, mode: "keys", lane, index, from: { lane, index }, height: 0 };
      beforeMove?.();
      dragRef.current = next;
      setDrag(next);
      say?.(`Picked up ${name}. Arrow keys move it, Space drops it, Escape puts it back.`);
      return;
    }
    if (d.mode !== "keys" || d.id !== id) return;
    const count = (k: K) => cardsIn(k, id).length;
    const posSay = (k: K, i: number) => say?.(`${name}, ${i + 1} of ${count(k) + 1} in ${laneLabel(k)}.`);
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const i = Math.max(0, Math.min(count(d.lane), d.index + (e.key === "ArrowUp" ? -1 : 1)));
      moveTo(d.lane, i);
      posSay(d.lane, i);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const step = e.key === "ArrowLeft" ? -1 : 1;
      let at = lanes.indexOf(d.lane);
      do at += step; while (at >= 0 && at < lanes.length && !canDrop(lanes[at]));
      if (at < 0 || at >= lanes.length) return;
      const k = lanes[at];
      const i = Math.min(d.index, count(k));
      moveTo(k, i);
      posSay(k, i);
    } else if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      dragRef.current = null;
      setDrag(null);
      if (d.lane !== d.from.lane || d.index !== d.from.index) {
        beforeMove?.();
        onDrop(d.id, d.lane, d.index);
        say?.(`${name} dropped in ${laneLabel(d.lane)}.`);
      } else say?.(`${name} dropped where it was.`);
    } else if (e.key === "Escape" || e.key === "Tab") {
      if (e.key === "Escape") e.preventDefault();
      beforeMove?.();
      dragRef.current = null;
      setDrag(null);
      say?.(`${name} is back where it was.`);
    }
  }

  return { drag, ghost, ghostEl, onPointerDown, onKeyDown };
}
