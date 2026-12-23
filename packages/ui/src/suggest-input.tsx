"use client";

import { forwardRef, useId, useLayoutEffect, useRef, useState, type InputHTMLAttributes } from "react";
import { keepInView } from "./dropdown";

export type Suggestion = { value: string; note?: string };

export type SuggestInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "list"> & {
  value: string;
  suggestions: Suggestion[];
  onPick: (value: string) => void;
};

const MAX = 50;

/**
 * A text box that suggests known values in Crumb's own menu, instead of the
 * browser's datalist. Free text stays allowed: Enter takes a suggestion only
 * once the arrows have moved onto one.
 */
export const SuggestInput = forwardRef<HTMLInputElement, SuggestInputProps>(function SuggestInput(
  { value, suggestions, onPick, onKeyDown, onFocus, onBlur, onChange, onClick, ...rest }, ref,
) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const menuRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const q = value.trim().toLowerCase();
  const rows = suggestions.filter(s => s.value.toLowerCase().includes(q) && s.value.toLowerCase() !== q).slice(0, MAX);
  const show = open && rows.length > 0;
  const optId = (i: number) => `${id}-${i}`;

  useLayoutEffect(() => { if (show) keepInView(menuRef.current); }, [show]);

  function shut() { setOpen(false); setActive(-1); }
  function take(v: string) { onPick(v); shut(); }
  function move(i: number) {
    setActive(i);
    document.getElementById(optId(i))?.scrollIntoView({ block: "nearest" });
  }

  return (
    <div style={{ position: "relative" }}>
      <input
        {...rest}
        ref={ref}
        value={value}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={show}
        aria-controls={show ? `${id}-list` : undefined}
        aria-activedescendant={show && active >= 0 ? optId(active) : undefined}
        autoComplete="off"
        // Opens on a click or on typing, so a field focused by the page itself
        // doesn't start with a menu over it.
        onClick={e => { setOpen(true); onClick?.(e); }}
        onChange={e => { setOpen(true); setActive(-1); onChange?.(e); }}
        onFocus={onFocus}
        onBlur={e => { shut(); onBlur?.(e); }}
        onKeyDown={e => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            if (!rows.length) return;
            e.preventDefault();
            if (!show) { setOpen(true); move(0); return; }
            const n = active + (e.key === "ArrowDown" ? 1 : -1);
            move(n < 0 ? rows.length - 1 : n % rows.length);
            return;
          }
          if (show && e.key === "Enter" && active >= 0 && rows[active]) { e.preventDefault(); take(rows[active].value); return; }
          if (show && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); shut(); return; }
          onKeyDown?.(e);
        }}
      />
      {show && (
        // preventDefault keeps focus (and an onBlur save) in the box while a row is clicked.
        <div ref={menuRef} id={`${id}-list`} role="listbox" aria-label="Suggestions" className="dd-menu" onMouseDown={e => e.preventDefault()}>
          {rows.map((s, i) => (
            <button
              key={s.value} id={optId(i)} type="button" role="option" tabIndex={-1} aria-selected={i === active}
              className={`dd-opt ${i === active ? "active" : ""}`} onMouseEnter={() => setActive(i)} onMouseLeave={() => setActive(-1)} onClick={() => take(s.value)}
            >
              <span className="dd-opt-label">{s.value}</span>
              {s.note && <span className="text-xs muted">{s.note}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
});
