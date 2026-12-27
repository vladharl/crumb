"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { floatMenu } from "@crumb/ui";

export type MenuAction = { label: string; onPick: () => void; icon?: ReactNode; hint?: string; disabled?: boolean };

/** A button that opens a short list of actions: the "…" on a page, or the arrow beside Send. */
export function ActionMenu({ label, icon, actions, disabled, className = "btn sm icon-only" }: {
  /** Names the button and its menu. */
  label: string;
  icon: ReactNode;
  actions: readonly MenuAction[];
  disabled?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();

  useLayoutEffect(() => (open ? floatMenu(menu.current, btn.current) : undefined), [open]);
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
    const away = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  function onKey(e: ReactKeyboardEvent) {
    if (!open) {
      if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); }
      return;
    }
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setOpen(false); btn.current?.focus(); return; }
    if (e.key === "Tab") { setOpen(false); return; }
    const rows = Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? []);
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const to = ({ ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 } as Record<string, number>)[e.key];
    if (to === undefined || rows.length === 0) return;
    e.preventDefault();
    rows[(to + rows.length) % rows.length]?.focus();
  }

  return (
    <div ref={root} className="dd" style={{ width: "auto" }} onKeyDown={onKey}>
      <button ref={btn} type="button" className={className} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open}
        aria-controls={open ? id : undefined} disabled={disabled} onClick={() => setOpen(!open)}>
        {icon}
      </button>
      {open && (
        <div ref={menu} id={id} className="dd-menu" role="menu" aria-label={label}>
          {actions.map(a => (
            <button key={a.label} type="button" role="menuitem" tabIndex={-1} className="dd-opt" disabled={a.disabled} title={a.hint}
              // Focus goes back first, so a dialog the action opens returns it here.
              onClick={() => { setOpen(false); btn.current?.focus(); a.onPick(); }}>
              {a.icon}
              <span className="dd-opt-label">{a.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
