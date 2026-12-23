"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Ic, Switch } from "@crumb/ui";
import css from "./sort-filter.module.css";
import { useSheetDrag } from "@/lib/useSheetDrag";

export type SortFilterOption = { value: string; label: string };

/** One filter: a value from a list, where `any` means "no filter". */
export type SortFilterGroup = {
  key: string;
  /** "Status", "Assignee": the row's name in the panel and on its chip. */
  label: string;
  value: string;
  any: string;
  options: SortFilterOption[];
  searchable?: boolean;
  onChange: (value: string) => void;
};

/** An on/off option, such as showing merged duplicates. */
export type SortFilterToggle = {
  key: string;
  label: string;
  on: boolean;
  onChange: (on: boolean) => void;
};

export type SortFilterProps = {
  sort: { value: string; options: SortFilterOption[]; onChange: (value: string) => void };
  groups: SortFilterGroup[];
  toggles?: SortFilterToggle[];
  /** Rows the current choices show, for the phone sheet's "Show N" button. */
  resultCount: number;
  onReset: () => void;
  /** The button is one item of the wrapping row around it; the chips take a line of their own below. */
  inline?: boolean;
};

/** A group's chosen option, or null when it is on its "any" value. */
export function activeOption(g: SortFilterGroup): SortFilterOption | null {
  if (g.value === g.any) return null;
  return g.options.find(o => o.value === g.value) ?? null;
}

/**
 * Sort and every filter behind one button. The button shows how many
 * filters are on, and each active filter shows as a chip beside it with an
 * × to drop it, so the state stays in sight while the panel is closed.
 *
 * The panel holds the sort as a segmented control and each filter as a row
 * that names its current value and opens in place to list the choices. On a
 * wide screen it is a popover under the button. On a phone it is a sheet
 * from the bottom edge, with a "Show N" button that closes it.
 */
export function SortFilter({ sort, groups, toggles = [], resultCount, onReset, inline = false }: SortFilterProps) {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const panelId = `${id}-panel`;
  // On a phone the panel is a sheet over the whole page, so it renders into
  // <body>: an ancestor's stacking context would otherwise keep it under the
  // sticky top bar.
  const [sheet, setSheet] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 640px)");
    const sync = () => setSheet(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  // On the phone, drag the sheet down to close it.
  const scrimRef = useRef<HTMLDivElement>(null);
  useSheetDrag(panelRef, { enabled: open && sheet, onClose: () => close(false), scrim: scrimRef });

  const active = groups.map(g => ({ g, o: activeOption(g) })).filter(x => x.o !== null);
  const onToggles = toggles.filter(t => t.on);
  const count = active.length + onToggles.length;
  const sortDefault = sort.options[0]?.value;
  const canReset = count > 0 || sort.value !== sortDefault;

  function close(focusButton = true) {
    setOpen(false);
    setExpanded(null);
    setQuery("");
    if (focusButton) btnRef.current?.focus();
  }

  // A click outside closes it (the phone sheet's scrim is outside too, and so is
  // the empty part of the filter's own row).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) || panelRef.current?.contains(t)) return;
      close(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  // The sheet holds the page still behind it.
  useEffect(() => {
    if (!open || !sheet) return;
    const was = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = was; };
  }, [open, sheet]);

  // Opening moves focus into the panel, to the chosen sort.
  useEffect(() => {
    if (!open) return;
    panelRef.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus({ preventScroll: true });
  }, [open]);

  function onKey(e: ReactKeyboardEvent) {
    if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      if (expanded) {
        // The first Escape folds the open row; the next one closes the panel.
        const row = expanded;
        setExpanded(null);
        setQuery("");
        panelRef.current?.querySelector<HTMLElement>(`[data-row="${row}"]`)?.focus();
      } else close();
    }
  }

  // Arrow keys move between radios in one group, as a radiogroup should.
  function onRadioKey(e: ReactKeyboardEvent<HTMLElement>) {
    const dir = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
    if (!dir) return;
    const group = e.currentTarget.closest('[role="radiogroup"]');
    if (!group) return;
    const radios = Array.from(group.querySelectorAll<HTMLElement>('[role="radio"]'));
    const at = radios.indexOf(e.currentTarget);
    const next = radios[(at + dir + radios.length) % radios.length];
    e.preventDefault();
    next?.focus();
  }

  function toggleRow(key: string) {
    setQuery("");
    setExpanded(prev => (prev === key ? null : key));
  }

  function pick(g: SortFilterGroup, value: string) {
    g.onChange(value);
    setExpanded(null);
    setQuery("");
    // Focus goes back to the row, which now names the new value.
    requestAnimationFrame(() => panelRef.current?.querySelector<HTMLElement>(`[data-row="${g.key}"]`)?.focus());
  }

  const sortLabel = sort.options.find(o => o.value === sort.value)?.label ?? "";

  const panel = (
    <div className={sheet ? css.sheetHost : css.popHost}>
      <div ref={scrimRef} className={css.scrim} aria-hidden onClick={() => close(false)} />
      <div
        ref={panelRef}
        id={panelId}
        role="dialog"
        aria-label="Sort and filter"
        className={css.panel}
      >
        <div className={css.grab} aria-hidden data-sheet-handle />
        <div className={css.head} data-sheet-handle>
          <span className={css.title}>Sort & filter</span>
          <button type="button" className={css.reset} onClick={onReset} disabled={!canReset}>
            Reset
          </button>
        </div>

        <div className={css.section}>
          <div className={css.sectionLabel} id={`${id}-sort`}>Sort</div>
          <div className={`seg ${css.sortSeg}`} role="radiogroup" aria-labelledby={`${id}-sort`}>
            {sort.options.map(o => (
              <button
                key={o.value}
                type="button"
                role="radio"
                aria-checked={o.value === sort.value}
                tabIndex={o.value === sort.value ? 0 : -1}
                onKeyDown={onRadioKey}
                onClick={() => sort.onChange(o.value)}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>

        <div className={css.section}>
          <div className={css.sectionLabel}>Filter</div>
          <div className={css.rows}>
            {groups.map(g => {
              const o = activeOption(g);
              const isOpen = expanded === g.key;
              const listId = `${id}-${g.key}`;
              const q = query.trim().toLowerCase();
              const shown = isOpen && g.searchable && q
                ? g.options.filter(x => x.label.toLowerCase().includes(q))
                : g.options;
              return (
                <div key={g.key} className={`${css.row} ${isOpen ? css.rowOpen : ""}`}>
                  <button
                    type="button"
                    data-row={g.key}
                    className={css.rowHead}
                    aria-expanded={isOpen}
                    aria-controls={isOpen ? listId : undefined}
                    onClick={() => toggleRow(g.key)}
                  >
                    <span className={css.rowLabel}>{g.label}</span>
                    <span className={`${css.rowValue} ${o ? css.rowValueOn : ""}`}>
                      {o ? o.label : g.options.find(x => x.value === g.any)?.label ?? "Any"}
                    </span>
                    <Ic.chevD className={css.rowChev} aria-hidden />
                  </button>
                  {isOpen && (
                    <div className={css.options} id={listId}>
                      {g.searchable && (
                        <input
                          className={`input ${css.search}`}
                          placeholder={`Find ${g.label.toLowerCase()}…`}
                          aria-label={`Find ${g.label.toLowerCase()}`}
                          value={query}
                          autoFocus
                          onChange={e => setQuery(e.target.value)}
                          onKeyDown={e => {
                            if (e.key === "Enter" && shown[0]) { e.preventDefault(); pick(g, shown[0].value); }
                            if (e.key === "ArrowDown") {
                              e.preventDefault();
                              e.currentTarget.parentElement?.querySelector<HTMLElement>('[role="radio"]')?.focus();
                            }
                          }}
                        />
                      )}
                      <div role="radiogroup" aria-label={g.label} className={css.optList}>
                        {shown.map(x => {
                          const on = x.value === g.value;
                          return (
                            <button
                              key={x.value}
                              type="button"
                              role="radio"
                              aria-checked={on}
                              className={css.opt}
                              onKeyDown={onRadioKey}
                              onClick={() => pick(g, x.value)}
                              // The chosen option, or the first, is the group's one Tab stop.
                              tabIndex={on || (!shown.some(s => s.value === g.value) && x === shown[0]) ? 0 : -1}
                              autoFocus={!g.searchable && on}
                            >
                              <span className={css.optLabel}>{x.label}</span>
                              {on && <Ic.check className={css.tick} aria-hidden />}
                            </button>
                          );
                        })}
                        {shown.length === 0 && <div className={css.empty}>No match</div>}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
            {toggles.map(t => (
              <label key={t.key} className={`${css.row} ${css.rowHead} ${css.toggleRow}`}>
                <span className={css.rowLabel}>{t.label}</span>
                <Switch on={t.on} onClick={() => t.onChange(!t.on)} />
              </label>
            ))}
          </div>
        </div>

        <div className={css.foot}>
          <button type="button" className={`btn primary ${css.done}`} onClick={() => close()}>
            {resultCount === 1 ? "Show 1 result" : `Show ${resultCount} results`}
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className={inline ? css.inline : css.root} onKeyDown={onKey}>
      <div className={css.anchor}>
        <button
          ref={btnRef}
          type="button"
          className={`dd-trigger sm ${css.trigger} ${open ? css.triggerOpen : ""}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          aria-label={`Sort and filter. Sorted by ${sortLabel}${count ? `, ${count} ${count === 1 ? "filter" : "filters"} on` : ""}`}
          onClick={() => (open ? close() : setOpen(true))}
        >
          <Ic.filter className={css.triggerIcon} aria-hidden />
          <span className={css.triggerText}>Sort & filter</span>
          {count > 0 && <span className={css.badge} aria-hidden>{count}</span>}
          <Ic.chevD className="dd-chev" aria-hidden />
        </button>
        {open && (sheet ? createPortal(panel, document.body) : panel)}
      </div>

      {/* The chips: one per active filter, each removes its own. */}
      {count > 0 && (
        <div className={css.chips}>
          {active.map(({ g, o }) => (
            <button
              key={g.key}
              type="button"
              className={css.chip}
              onClick={() => g.onChange(g.any)}
              aria-label={`Remove filter ${g.label}: ${o!.label}`}
              title={`${g.label}: ${o!.label}`}
            >
              <span className={css.chipKey}>{g.label}</span>
              <span className={css.chipVal}>{o!.label}</span>
              <Ic.x className={css.chipX} aria-hidden />
            </button>
          ))}
          {onToggles.map(t => (
            <button
              key={t.key}
              type="button"
              className={css.chip}
              onClick={() => t.onChange(false)}
              aria-label={`Remove ${t.label}`}
            >
              <span className={css.chipVal}>{t.label}</span>
              <Ic.x className={css.chipX} aria-hidden />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
