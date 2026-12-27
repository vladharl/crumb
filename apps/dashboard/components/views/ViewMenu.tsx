"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Ic, keepInView } from "@crumb/ui";
import type { SavedView } from "@/lib/views/url";
import css from "./views.module.css";

export type Preset = { value: string; label: string; /** Shown in the open list only. */ count?: number; hint?: string };

/** One menu for what the page shows: its own views, then the ones shared with you, then yours. */
export function ViewMenu({ label, presets, preset, views, view, onPreset, onView, onNew, className = "" }: {
  /** Names the menu: "Roadmap view". */
  label: string;
  presets: readonly Preset[];
  /** The page's own view on screen, when no saved one is. */
  preset: string;
  views: readonly SavedView[];
  view: SavedView | null;
  onPreset: (value: string) => void;
  onView: (v: SavedView) => void;
  /** Absent when there is nothing to save. */
  onNew?: () => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const isShared = (v: SavedView) => v.audience === "everyone" || !v.mine || (v.audience === "some" && v.people.length > 0);
  const shared = views.filter(isShared);
  const own = views.filter(v => !isShared(v));
  const now = view ? view.name : presets.find(p => p.value === preset)?.label ?? "";

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    (menu.current?.querySelector<HTMLElement>('[aria-selected="true"]') ?? menu.current?.querySelector<HTMLElement>('[role="option"]'))?.focus({ preventScroll: true });
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  useLayoutEffect(() => { if (open) keepInView(menu.current); }, [open]);

  const shut = (fn?: () => void) => { setOpen(false); btn.current?.focus(); fn?.(); };
  function onKey(e: ReactKeyboardEvent) {
    if (!open) { if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); } return; }
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); shut(); return; }
    if (e.key === "Tab") { setOpen(false); return; }
    const rows = Array.from(menu.current?.querySelectorAll<HTMLElement>("button") ?? []);
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const to = ({ ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 } as Record<string, number>)[e.key];
    if (to !== undefined) { e.preventDefault(); rows[Math.max(0, Math.min(rows.length - 1, to))]?.focus(); }
  }
  const row = (key: string, text: string, on: boolean, pick: () => void, hint?: string) => (
    <button key={key} type="button" role="option" aria-selected={on} tabIndex={-1} className="dd-opt" title={hint} onClick={() => shut(pick)}>
      <span className="dd-opt-label">{text}</span>
      {on && <Ic.check className="dd-tick" />}
    </button>
  );
  const part = (name: string, list: readonly SavedView[]) => list.length > 0 && (
    <div role="group" aria-label={name} className={css.part}>
      <span className={css.partName} aria-hidden>{name}</span>
      {list.map(v => row(v.id, v.name, v.id === view?.id, () => onView(v)))}
    </div>
  );

  return (
    <div ref={root} className={`dd ${css.viewMenu} ${className}`} onKeyDown={onKey}>
      <button ref={btn} type="button" className="dd-trigger sm" aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? id : undefined} aria-label={`${label}: ${now}`} onClick={() => setOpen(!open)}>
        {view && isShared(view) && <Ic.users className={css.icon} aria-hidden />}
        <span className="dd-value">{now}</span>
        <Ic.chevD className="dd-chev" aria-hidden />
      </button>
      {open && (
        <div ref={menu} className={`dd-menu ${css.viewList}`}>
          <div role="listbox" id={id} aria-label={label}>
            {presets.map(p => row(p.value, p.count === undefined ? p.label : `${p.label} · ${p.count}`, !view && p.value === preset, () => onPreset(p.value), p.hint))}
            {part("Shared", shared)}
            {part("Just you", own)}
          </div>
          {onNew && (
            <button type="button" tabIndex={-1} className={`dd-opt dd-create ${css.newView}`} onClick={() => shut(onNew)}>
              <Ic.plus className="dd-tick" /><span className="dd-opt-label">New view</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
