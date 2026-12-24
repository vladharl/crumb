"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { DropdownSkeleton, Ic, keepInView } from "@crumb/ui";

// A dropdown that holds a set of on/off choices (Vlad's rule: choices go in a
// dropdown, never one tile per choice on the page). The trigger names how
// many are picked, or `none` when the set is empty. Rows are checkbox menu
// items: Space or Enter toggles, arrows move, Escape closes.
export function MultiPick({
  options, value, onChange, ariaLabel, none, disabled, size, align = "end", onOpen, loading = false, footer,
}: {
  options: ReadonlyArray<{ value: string; label: string }>;
  value: readonly string[];
  onChange: (next: string[]) => void;
  ariaLabel: string;
  none: string;
  disabled?: boolean;
  size?: "sm";
  /** The edge of the trigger the menu lines up with. */
  align?: "start" | "end";
  /** Called when the menu opens, for a list that loads on demand. */
  onOpen?: () => void;
  /** The list is still loading: placeholder rows under the rows shown so far. */
  loading?: boolean;
  /** One action under the choices. */
  footer?: { label: string; onClick: () => void };
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  const picked = options.filter(o => value.includes(o.value));
  const summary = picked.length === 0 ? none
    : picked.length <= 2 ? picked.map(p => p.label).join(", ")
    : `${picked.length} of ${options.length}`;

  useLayoutEffect(() => {
    if (open) keepInView(root.current?.querySelector<HTMLElement>(".dd-menu") ?? null);
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    root.current?.querySelector<HTMLElement>('[role="menuitemcheckbox"]')?.focus();
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  function toggle(v: string) {
    onChange(value.includes(v) ? value.filter(x => x !== v) : [...value, v]);
  }

  function onKey(e: React.KeyboardEvent) {
    const rows = Array.from(root.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") { e.preventDefault(); setOpen(false); root.current?.querySelector<HTMLElement>(".dd-trigger")?.focus(); }
    if (e.key === "ArrowDown") { e.preventDefault(); rows[Math.min(rows.length - 1, at + 1)]?.focus(); }
    if (e.key === "ArrowUp") { e.preventDefault(); rows[Math.max(0, at - 1)]?.focus(); }
  }

  return (
    <div ref={root} style={{ position: "relative" }} className="dd-inline" onKeyDown={onKey}>
      <button
        type="button"
        className={`dd-trigger${size === "sm" ? " sm" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={`${id}-menu`}
        aria-label={`${ariaLabel}: ${summary}`}
        disabled={disabled}
        onClick={() => { if (!open) onOpen?.(); setOpen(!open); }}
      >
        <span className={`dd-value${picked.length === 0 ? " dd-ph" : ""}`}>{summary}</span>
        <Ic.chevD className="dd-chev" />
      </button>
      {open && (
        <div className="dd-menu" role="menu" id={`${id}-menu`} aria-label={ariaLabel} style={align === "end" ? { left: "auto", right: 0 } : { left: 0, right: "auto" }}>
          {options.map(o => {
            const on = value.includes(o.value);
            return (
              <button
                key={o.value}
                type="button"
                role="menuitemcheckbox"
                aria-checked={on}
                className="dd-opt"
                onClick={() => toggle(o.value)}
              >
                <span className="dd-opt-label">{o.label}</span>
                {on ? <Ic.check className="dd-tick" /> : <span className="dd-tick" />}
              </button>
            );
          })}
          {loading && <DropdownSkeleton />}
          {footer && !loading && (
            <button type="button" role="menuitem" className="dd-opt dd-create" onClick={() => { setOpen(false); footer.onClick(); }}>
              <span className="dd-opt-label">{footer.label}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
