"use client";

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useFlip } from "@/lib/flip";
import { tick } from "@/lib/haptics";
import { useToast } from "@/components/toast";
import { saveOrder } from "./actions";
import s from "./home.module.css";

export type GridCard = { id: string; wide: boolean; label: string; node: ReactNode };

const HOLD_MS = 300;
const SLOP = 8;
const EDGE = 72;
const MAX_SPEED = 14;
const SETTLE_MS = 200;
// Controls keep their own press. Links don't: a hold on a card's title picks
// the card up, and the click after the drop is swallowed.
const NO_HOLD = "button, input, select, textarea, label, summary, [data-no-drag]";

/*
 * Home's cards, in the order this person keeps them. Press and hold a card
 * (mouse or touch) to pick it up, drag it to its new place, let go. Keyboard:
 * Alt and an arrow key moves the card that holds the focus. The new order is
 * saved for this person only. In the demo it moves on screen and is not saved.
 */
export function HomeGrid({ cards, readOnly, handle = ".card-head", onSave, quick = false, className }: {
  cards: GridCard[];
  readOnly: boolean;
  // Where a hold starts, inside a card: Home's cards lift by their top bar,
  // so the rest of a card scrolls and selects as usual. null = anywhere.
  handle?: string | null;
  // Edit Home's mockup keeps the order itself instead of saving it.
  onSave?: (order: string[]) => void;
  // A mouse lifts a card as soon as it moves, without the hold.
  quick?: boolean;
  className?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const snapshot = useFlip(root, { duration: 220 });
  const toast = useToast();
  const [order, setOrder] = useState(() => cards.map((c) => c.id));
  const [lifted, setLifted] = useState<string | null>(null);
  const [say, setSay] = useState("");
  const orderRef = useRef(order);
  orderRef.current = order;

  // A new list from the server (cards added or removed in Edit) wins.
  const key = cards.map((c) => c.id).join(",");
  useEffect(() => { setOrder(cards.map((c) => c.id)); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const byId = new Map(cards.map((c) => [c.id, c]));
  const drag = useRef<{ id: string; grabX: number; grabY: number; x: number; y: number; dx: number; dy: number; start: string[] } | null>(null);

  // Touch: a card that is up holds the page still. The listener is there
  // before any touch starts, so the browser waits for it instead of
  // scrolling on its own and cancelling the drag.
  useEffect(() => {
    const node = root.current;
    if (!node) return;
    const hold = (ev: TouchEvent) => { if (drag.current && ev.cancelable) ev.preventDefault(); };
    node.addEventListener("touchmove", hold, { passive: false });
    return () => node.removeEventListener("touchmove", hold);
  }, []);

  const el = (id: string) => root.current?.querySelector<HTMLElement>(`[data-card="${id}"]`) ?? null;

  // Keep the lifted card under the pointer, wherever the layout put it.
  const place = () => {
    const d = drag.current;
    const node = d && el(d.id);
    if (!d || !node) return;
    const r = node.getBoundingClientRect();
    const left = r.left - d.dx;
    const top = r.top - d.dy;
    d.dx = d.x - d.grabX - left;
    d.dy = d.y - d.grabY - top;
    node.style.transform = `translate(${d.dx}px, ${d.dy}px) scale(1.02)`;
  };
  useLayoutEffect(place, [order]);

  const save = (next: string[], before: string[]) => {
    if (next.join(",") === before.join(",")) return;
    tick();
    if (onSave) { onSave(next); return; }
    if (readOnly) return;
    saveOrder(next).then((r) => {
      if (!r.ok) toast.show({ message: "Couldn't save the new order. Try again.", tone: "error" });
    }).catch(() => toast.show({ message: "Couldn't save the new order. Try again.", tone: "error" }));
  };

  const move = (id: string, to: number) => {
    const cur = orderRef.current;
    const from = cur.indexOf(id);
    if (from < 0 || from === to) return;
    const next = cur.filter((x) => x !== id);
    next.splice(Math.max(0, Math.min(to, next.length)), 0, id);
    snapshot();
    orderRef.current = next;
    setOrder(next);
  };

  // Where the pointer says the lifted card belongs: before or after the card
  // under it, by which half of that card the pointer is in.
  const target = (x: number, y: number, id: string) => {
    const under = document.elementsFromPoint(x, y)
      .map((n) => (n as HTMLElement).closest?.<HTMLElement>("[data-card]"))
      .find((n) => n && n.dataset.card !== id);
    if (!under) return;
    const over = under.dataset.card!;
    const r = under.getBoundingClientRect();
    const after = byId.get(over)?.wide || r.width > (root.current?.clientWidth ?? 0) * 0.7
      ? y > r.top + r.height / 2
      : x > r.left + r.width / 2;
    const without = orderRef.current.filter((c) => c !== id);
    move(id, without.indexOf(over) + (after ? 1 : 0));
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>, id: string) => {
    const at = e.target as HTMLElement;
    if (e.button !== 0 || lifted || at.closest(NO_HOLD)) return;
    if (handle && !at.closest(handle)) return;
    const node = e.currentTarget;
    const pointerType = e.pointerType;
    const sx = e.clientX;
    const sy = e.clientY;
    let lastX = sx;
    let lastY = sy;
    let up = false;
    let raf = 0;

    const lift = () => {
      const r = node.getBoundingClientRect();
      drag.current = { id, grabX: sx - r.left, grabY: sy - r.top, x: lastX, y: lastY, dx: 0, dy: 0, start: orderRef.current };
      up = true;
      setLifted(id);
      document.documentElement.classList.add("card-dragging");
      window.getSelection()?.removeAllRanges();
      tick();
      place();
      raf = requestAnimationFrame(scroll);
    };
    const timer = window.setTimeout(lift, HOLD_MS);

    const scroll = () => {
      let dy = 0;
      if (lastY < EDGE) dy = -MAX_SPEED * Math.min(1, (EDGE - lastY) / EDGE);
      else if (lastY > window.innerHeight - EDGE) dy = MAX_SPEED * Math.min(1, (lastY - (window.innerHeight - EDGE)) / EDGE);
      if (dy) { window.scrollBy(0, dy); place(); target(lastX, lastY, id); }
      raf = requestAnimationFrame(scroll);
    };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerType !== pointerType) return;
      lastX = ev.clientX;
      lastY = ev.clientY;
      if (!up) {
        if (Math.hypot(lastX - sx, lastY - sy) <= SLOP) return;
        if (quick && pointerType === "mouse") { window.clearTimeout(timer); lift(); }
        else { stop(false); return; }
      }
      const d = drag.current!;
      d.x = lastX;
      d.y = lastY;
      place();
      target(lastX, lastY, id);
    };
    const onClick = (ev: MouseEvent) => { ev.preventDefault(); ev.stopPropagation(); };
    const onMenu = (ev: Event) => { if (up) ev.preventDefault(); };
    const onKey = (ev: KeyboardEvent) => { if (ev.key === "Escape" && up) { ev.preventDefault(); stop(false, true); } };

    function stop(commit: boolean, putBack = false) {
      window.clearTimeout(timer);
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("contextmenu", onMenu, true);
      window.removeEventListener("keydown", onKey, true);
      if (!up) return;
      const d = drag.current!;
      if (putBack) { snapshot(); orderRef.current = d.start; setOrder(d.start); }
      // The click that ends a hold must not open the card's link.
      window.addEventListener("click", onClick, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener("click", onClick, true), 50);
      // Glide into its slot, then drop.
      const n = el(id);
      if (n) {
        n.style.transition = `transform ${SETTLE_MS}ms cubic-bezier(.2,.9,.3,1.2)`;
        n.style.transform = "";
        window.setTimeout(() => { n.style.transition = ""; }, SETTLE_MS);
      }
      drag.current = null;
      setLifted(null);
      document.documentElement.classList.remove("card-dragging");
      if (commit) save(orderRef.current, d.start);
    }
    const onUp = (ev: PointerEvent) => { if (ev.pointerType === pointerType) stop(true); };
    const onCancel = () => stop(up, false);

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("contextmenu", onMenu, true);
    window.addEventListener("keydown", onKey, true);
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>, id: string) => {
    if (!e.altKey) return;
    const step = e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : 0;
    if (!step) return;
    e.preventDefault();
    const before = orderRef.current;
    const at = before.indexOf(id) + step;
    if (at < 0 || at >= before.length) return;
    move(id, at);
    setSay(`${byId.get(id)?.label}: moved to place ${at + 1} of ${before.length}.`);
    save(orderRef.current, before);
  };

  return (
    <>
      <div ref={root} className={className ?? s.grid}>
        {order.map((id) => {
          const c = byId.get(id);
          if (!c) return null;
          const cls = [c.wide ? s.wide : "", s.cell, lifted === id ? s.lifted : ""].filter(Boolean).join(" ");
          return (
            <div
              key={id}
              data-card={id}
              data-flip={lifted === id ? undefined : id}
              className={cls}
              onPointerDown={(e) => onPointerDown(e, id)}
              onKeyDown={(e) => onKeyDown(e, id)}
              // A held link would start the browser's own drag and cancel ours.
              onDragStart={(e) => e.preventDefault()}
            >
              {c.node}
            </div>
          );
        })}
      </div>
      <p aria-live="polite" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap" }}>{say}</p>
    </>
  );
}
