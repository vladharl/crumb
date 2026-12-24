"use client";

import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import type { RoomPage } from "@/components/RoomNav";

const OPEN_MS = 70;
const CLOSE_MS = 140;

// One panel at a time: a row that opens shuts the one before it at once.
let shutOpenOne: (() => void) | null = null;

/**
 * One row of the folded sidebar, where icons have no words. Pointing at it (or
 * tabbing to it) opens a panel beside the bar: the room's own pages, or just
 * the name when it has none. With `on` false it is only a wrapper.
 *
 * The panel is position: fixed because the sidebar clips what leaves it.
 * data-folded tells NavGlide to light the room, not the page picked in here.
 */
export function SideFly({ on, label, pages = [], questions = 6, children }: { on: boolean; label: string; pages?: RoomPage[]; questions?: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const path = usePathname();

  const later = (next: boolean, ms: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(next), ms);
  };
  const close = () => { clearTimeout(timer.current); setOpen(false); };

  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => { close(); }, [path, on]);
  useLayoutEffect(() => {
    if (!open) return;
    const shut = () => { clearTimeout(timer.current); setOpen(false); };
    shutOpenOne?.();
    shutOpenOne = shut;
    return () => { if (shutOpenOne === shut) shutOpenOne = null; };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // From inside the panel, focus goes back to the icon, not to <body>.
      if (row.current?.querySelector(".side-fly")?.contains(document.activeElement)) row.current.querySelector<HTMLElement>("a")?.focus();
      close();
    };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [open]);

  // A finger has no hover: a tap just opens the room.
  const mouse = (e: PointerEvent, next: boolean) => { if (on && e.pointerType === "mouse") later(next, next ? OPEN_MS : CLOSE_MS); };

  return (
    <div
      ref={row}
      className="side-group-links"
      data-glide-parent=""
      onPointerEnter={e => mouse(e, true)}
      onPointerLeave={e => mouse(e, false)}
      onFocus={e => { if (on && e.target.matches(":focus-visible")) { clearTimeout(timer.current); setOpen(true); } }}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) close(); }}
      onClick={e => { if ((e.target as Element).closest("a")) close(); }}
    >
      {children}
      {on && open && <Panel row={row} label={label} pages={pages} questions={questions} />}
    </div>
  );
}

function Panel({ row, label, pages, questions }: { row: React.RefObject<HTMLDivElement | null>; label: string; pages: RoomPage[]; questions: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const path = usePathname();
  const q = useSearchParams();
  const params = new URLSearchParams(q?.toString() ?? "");
  const current = pages.find(p => !p.external && (p.match ? p.match(path, params) : path === p.href));
  const [all, setAll] = useState(pages.indexOf(current!) >= questions);
  const expanded = useRef(false);

  // Beside its icon, moved up when it would run off the bottom.
  useLayoutEffect(() => {
    const el = ref.current, icon = row.current?.querySelector("a");
    if (!el || !icon) return;
    const r = icon.getBoundingClientRect();
    const top = pages.length ? r.top - 6 : r.top + (r.height - el.offsetHeight) / 2;
    el.style.left = `${r.right}px`;
    el.style.top = `${Math.max(8, Math.min(top, window.innerHeight - el.offsetHeight - 8))}px`;
    // "More reports" is gone once pressed: focus goes on to the first of them.
    if (all && expanded.current) el.querySelectorAll("a")[questions]?.focus();
  }, [row, pages.length, all, questions]);

  if (pages.length === 0) {
    // The link already carries this name for screen readers.
    return <div ref={ref} className="side-fly" data-folded="" aria-hidden="true"><span className="side-tip">{label}</span></div>;
  }
  return (
    <div ref={ref} className="side-fly" data-folded="" role="group" aria-label={`${label} pages`}>
      <div className="side-fly-box">
        <span className="side-fly-title" aria-hidden="true">{label}</span>
        {(all ? pages : pages.slice(0, questions)).map(p => p.external ? (
          <a key={p.href} href={p.href} target="_blank" rel="noopener noreferrer" className="side-sub-item" aria-label={`${p.label} (opens in a new tab)`}>{p.label} ↗</a>
        ) : (
          <Link key={p.href} href={p.href} className="side-sub-item" aria-current={p === current ? "page" : undefined}>{p.label}</Link>
        ))}
        {!all && pages.length > questions && (
          <button type="button" className="side-sub-item side-fly-more" onClick={() => { expanded.current = true; setAll(true); }}>More {label.toLowerCase()}</button>
        )}
      </div>
    </div>
  );
}
