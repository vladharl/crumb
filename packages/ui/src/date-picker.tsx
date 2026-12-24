"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Ic } from "./icons";
import { dropdownName, floatMenu, keepInView } from "./dropdown";

const DAY = 86_400_000;
const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

// Days are plain "YYYY-MM-DD" strings, worked out in UTC so no time zone or
// clock change can move one.
const at = (day: string) => Date.parse(`${day}T00:00:00Z`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(at(s));
const say = (day: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone: "UTC" }).format(at(day));

/** Today where the person is. */
function today(): string {
  const n = new Date();
  return iso(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()));
}

/** `day` moved by whole months, held to the month's last day (31 Jan + 1 is 28 Feb). */
export function addMonths(day: string, n: number): string {
  const d = new Date(at(day));
  const first = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1);
  const f = new Date(first);
  const last = new Date(Date.UTC(f.getUTCFullYear(), f.getUTCMonth() + 1, 0)).getUTCDate();
  return iso(first + (Math.min(d.getUTCDate(), last) - 1) * DAY);
}

/** The weeks that show a day's month, Sunday first; null pads the ends. */
export function monthWeeks(day: string): Array<Array<string | null>> {
  const month = day.slice(0, 7);
  const first = at(`${month}-01`);
  const cells: Array<string | null> = Array(new Date(first).getUTCDay()).fill(null);
  for (let ms = first; iso(ms).startsWith(month); ms += DAY) cells.push(iso(ms));
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
}

export type DatePickerProps = {
  /** "YYYY-MM-DD", or "" for none. */
  value: string;
  onChange: (day: string) => void;
  ariaLabel: string;
  placeholder?: string;
  /** The first day that can be picked. */
  min?: string;
  disabled?: boolean;
  /** Offer "No date" in the calendar. */
  clearable?: boolean;
  /** Open at once, for a picker that a menu choice brings up. */
  autoOpen?: boolean;
  onClose?: () => void;
  size?: "sm";
  className?: string;
  buttonStyle?: CSSProperties;
  /** Lay the calendar over whatever clips it: for a picker inside a panel that scrolls. */
  floating?: boolean;
};

/**
 * A day, picked from Crumb's own calendar instead of the browser's. Arrows
 * move by day and week, Page Up and Page Down by month, Home and End to the
 * week's ends, Enter picks, Escape closes.
 */
export function DatePicker({ value, onChange, ariaLabel, placeholder = "Pick a day", min, disabled, clearable, autoOpen = false, onClose, size, className, buttonStyle, floating = false }: DatePickerProps) {
  const picked = isDay(value) ? value : "";
  const [open, setOpen] = useState(autoOpen);
  const [cursor, setCursor] = useState(() => picked || today());
  const [flip, setFlip] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  // Only a keyboard move (or opening) takes focus to the day.
  const focusDay = useRef(true);
  const titleId = useId();
  const now = today();

  function show() {
    setCursor(picked || (min && min > now ? min : now));
    focusDay.current = true;
    setOpen(true);
  }
  function close(refocus = true) {
    setOpen(false);
    if (refocus) btnRef.current?.focus();
    onClose?.();
  }
  function pick(day: string) {
    if (day && min && day < min) return;
    onChange(day);
    close();
  }

  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!rootRef.current?.contains(e.target as Node)) closeRef.current(false); };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const r = btnRef.current?.getBoundingClientRect();
    if (r) setFlip(window.innerHeight - r.bottom < 330 && r.top > 330);
  }, [open]);
  useLayoutEffect(() => {
    if (!open) return;
    if (floating) return floatMenu(popRef.current, btnRef.current);
    keepInView(popRef.current);
  }, [open, flip, floating]);

  useEffect(() => {
    if (!open || !focusDay.current) return;
    focusDay.current = false;
    popRef.current?.querySelector<HTMLElement>(`[data-day="${cursor}"]`)?.focus({ preventScroll: true });
  }, [open, cursor]);

  function go(day: string) { focusDay.current = true; setCursor(day); }

  function onKey(e: ReactKeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // don't also close a parent dialog
      close();
      return;
    }
    if (!(e.target as HTMLElement).dataset.day) return;
    const step = (n: number) => iso(at(cursor) + n * DAY);
    const week = new Date(at(cursor)).getUTCDay();
    const to = ({
      ArrowLeft: () => step(-1), ArrowRight: () => step(1), ArrowUp: () => step(-7), ArrowDown: () => step(7),
      PageUp: () => addMonths(cursor, -1), PageDown: () => addMonths(cursor, 1),
      Home: () => step(-week), End: () => step(6 - week),
    } as Record<string, () => string>)[e.key];
    if (to) { e.preventDefault(); go(to()); }
  }

  return (
    <div
      ref={rootRef}
      className={`dd ${className ?? ""}`}
      style={{ position: "relative", display: "inline-block" }}
      onBlur={e => { if (open && e.relatedTarget && !rootRef.current?.contains(e.relatedTarget as Node)) close(false); }}
    >
      <button
        ref={btnRef}
        type="button"
        className={`dd-trigger ${size === "sm" ? "sm" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={dropdownName(ariaLabel, picked ? say(picked, { day: "numeric", month: "long", year: "numeric" }) : null, placeholder)}
        disabled={disabled}
        onClick={() => (open ? close() : show())}
        style={buttonStyle}
      >
        <span className={`dd-value ${picked ? "" : "dd-ph"}`}>
          {picked ? say(picked, { day: "numeric", month: "short", year: "numeric" }) : placeholder}
        </span>
        <Ic.chevD className="dd-chev" />
      </button>
      {open && (
        <div ref={popRef} className={`dd-menu dp ${flip && !floating ? "up" : ""}`} role="dialog" aria-label={ariaLabel} onKeyDown={onKey}>
          <div className="dp-head">
            <button type="button" className="dp-nav" aria-label="Previous month" onClick={() => setCursor(addMonths(cursor, -1))}><Ic.chevD style={{ transform: "rotate(90deg)" }} /></button>
            <span id={titleId} className="dp-title" aria-live="polite">{say(cursor, { month: "long", year: "numeric" })}</span>
            <button type="button" className="dp-nav" aria-label="Next month" onClick={() => setCursor(addMonths(cursor, 1))}><Ic.chevD style={{ transform: "rotate(-90deg)" }} /></button>
          </div>
          <div role="grid" aria-labelledby={titleId} className="dp-grid">
            <div role="row" className="dp-week">
              {WEEKDAYS.map(d => <span key={d} role="columnheader" className="dp-wd">{d}</span>)}
            </div>
            {monthWeeks(cursor).map((w, i) => (
              <div role="row" className="dp-week" key={i}>
                {w.map((d, k) => d ? (
                  <button
                    key={d}
                    type="button"
                    role="gridcell"
                    data-day={d}
                    className="dp-day"
                    tabIndex={d === cursor ? 0 : -1}
                    aria-label={say(d, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
                    aria-selected={d === picked}
                    aria-current={d === now ? "date" : undefined}
                    // aria-disabled, so the arrows can still cross a day too early to pick.
                    aria-disabled={(!!min && d < min) || undefined}
                    onClick={() => pick(d)}
                  >
                    {Number(d.slice(8))}
                  </button>
                ) : <span key={`x${k}`} role="gridcell" />)}
              </div>
            ))}
          </div>
          {clearable && picked && <button type="button" className="dd-opt" onClick={() => pick("")}>No date</button>}
        </div>
      )}
    </div>
  );
}
