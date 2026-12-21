"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Dropdown, Ic, STATUS_LABELS, StatusDot, OPEN_STATUSES, type Status } from "@crumb/ui";
import { RANGES, rangeText, resolveRange } from "@/lib/areas-range";
import { MAP_STATUSES, isDefaultStatuses, mapHref, type MapState, type MapView, type SizeBy } from "@/lib/areas-url";
import { switchView } from "./MapMotion";
import { ARR_BANDS, EMPTY_ACCOUNT_FILTERS, NOT_SET, withFieldFilter, type AccountFilters, type ArrBand } from "@/lib/account-filters";
import css from "../inbox/sort-filter.module.css";
import s from "./areas.module.css";

const VIEW_OPTIONS: Array<{ value: MapView; label: string }> = [
  { value: "nested", label: "Tree" },
  { value: "org", label: "Org chart" },
  { value: "radial", label: "Radial" },
];
const SIZE_OPTIONS: Array<{ value: SizeBy; label: string }> = [
  { value: "arr", label: "Size by ARR" },
  { value: "count", label: "Size by requests" },
];

/**
 * The map's controls, as dropdowns: the view, the size measure, and one
 * Filter button for status and date range (the inbox's Sort & filter
 * pattern). Active filters show as chips beside it. Every change is a URL,
 * so the server renders the map and links stay shareable.
 */
type PickRow = { key: string; label: string; value: string | null; options: Array<{ value: string; label: string }>; set: (v: string | null) => void };

export function MapControls({ state, statusCounts, areaCount, fields = [], arrHidden = false, cohorts = [] }: {
  state: MapState;
  /** Product analytics cohorts picked in Settings > Integrations. */
  cohorts?: Array<{ id: string; name: string }>;
  arrHidden?: boolean;
  /** Pick-one and pick-several custom fields, offered as filters. */
  fields?: Array<{ id: string; label: string; options: string[] }>;
  statusCounts: Record<string, number>;
  /** Areas the current filters show, for the phone sheet's button. */
  areaCount: number;
}) {
  const router = useRouter();
  const go = (patch: Partial<MapState>) => router.push(mapHref({ ...state, ...patch }), { scroll: false });

  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [from, setFrom] = useState(state.from ?? "");
  const [to, setTo] = useState(state.to ?? "");
  const [custom, setCustom] = useState(state.t === "custom");
  const rootRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const [sheet, setSheet] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 640px)");
    const sync = () => setSheet(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  const statuses = state.s ?? MAP_STATUSES.filter((x) => OPEN_STATUSES.has(x));
  const statusOn = state.s !== null && !isDefaultStatuses(state.s);
  const rangeOn = state.t !== "all";
  const acct: AccountFilters = state.acct ?? EMPTY_ACCOUNT_FILTERS;
  const setAcct = (a: AccountFilters) => go({ acct: a });
  // ARR band and each custom field: a one-choice row, like the inbox's.
  const pickRows: PickRow[] = [
    ...(arrHidden ? [] : [{
      key: "arr", label: "ARR", value: acct.arr,
      options: ARR_BANDS.map((b) => ({ value: b.value, label: b.label })),
      set: (v: string | null) => setAcct({ ...acct, arr: v as ArrBand | null }),
    }]),
    ...(cohorts.length ? [{
      key: "cohort", label: "Cohort", value: acct.cohort ?? null,
      options: cohorts.map((c) => ({ value: c.id, label: c.name })),
      set: (v: string | null) => setAcct({ ...acct, cohort: v }),
    }] : []),
    ...fields.map((f) => ({
      key: `cf.${f.id}`, label: f.label, value: acct.fields[f.id] ?? null,
      options: [...f.options.map((o) => ({ value: o, label: o })), { value: NOT_SET, label: "Not set" }],
      set: (v: string | null) => setAcct(withFieldFilter(acct, f.id, v)),
    })),
  ];
  const pickOn = pickRows.filter((r) => r.value !== null);
  const pickText = (r: PickRow) => r.options.find((o) => o.value === r.value)?.label ?? "Any";
  const count = (statusOn ? 1 : 0) + (rangeOn ? 1 : 0) + pickOn.length;
  const openAll = MAP_STATUSES.filter((x) => OPEN_STATUSES.has(x)).every((x) => statuses.includes(x));
  const extras = statuses.filter((x) => !OPEN_STATUSES.has(x)).map((x) => STATUS_LABELS[x as Status]);
  const statusText = !statusOn ? "Open"
    : openAll && extras.length ? `Open + ${extras.join(", ")}`
    : statuses.length <= 2 ? statuses.map((x) => STATUS_LABELS[x as Status]).join(", ")
    : `${statuses.length} statuses`;
  const range = resolveRange({ t: state.t === "custom" ? undefined : state.t, from: state.from, to: state.to });
  const rangeLabel = state.t === "custom" ? rangeText(range) ?? "Custom" : RANGES.find((r) => r.key === state.t)?.label ?? "All";

  function close(focusButton = true) {
    setOpen(false);
    setExpanded(null);
    if (focusButton) btnRef.current?.focus();
  }
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (rootRef.current?.contains(t) || panelRef.current?.contains(t)) return;
      close(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);
  useEffect(() => {
    if (!open || !sheet) return;
    const was = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = was; };
  }, [open, sheet]);

  function onKey(e: ReactKeyboardEvent) {
    if (e.key !== "Escape" || !open) return;
    e.preventDefault();
    e.stopPropagation();
    if (expanded) setExpanded(null); else close();
  }

  function toggleStatus(x: string) {
    const next = statuses.includes(x) ? statuses.filter((y) => y !== x) : [...statuses, x];
    if (!next.length) return; // At least one status stays on.
    go({ s: isDefaultStatuses(next) ? null : next });
  }
  const resetStatus = () => go({ s: null });
  const resetRange = () => { setCustom(false); setFrom(""); setTo(""); go({ t: "all", from: undefined, to: undefined }); };

  const panel = (
    <div className={sheet ? css.sheetHost : css.popHost}>
      <div className={css.scrim} aria-hidden onClick={() => close(false)} />
      <div ref={panelRef} role="dialog" aria-label="Filter" className={`${css.panel} ${s.mapPanel}`}>
        <div className={css.grab} aria-hidden />
        <div className={css.head}>
          <span className={css.title}>Filter</span>
          <button type="button" className={css.reset} disabled={!count}
            onClick={() => { setCustom(false); setFrom(""); setTo(""); go({ s: null, t: "all", from: undefined, to: undefined, acct: EMPTY_ACCOUNT_FILTERS }); }}>
            Reset
          </button>
        </div>
        <div className={css.section}>
          <div className={css.rows}>
            <div className={`${css.row} ${expanded === "status" ? css.rowOpen : ""}`}>
              <button type="button" className={css.rowHead} aria-expanded={expanded === "status"}
                onClick={() => setExpanded(expanded === "status" ? null : "status")}>
                <span className={css.rowLabel}>Status</span>
                <span className={`${css.rowValue} ${statusOn ? css.rowValueOn : ""}`}>{statusText}</span>
                <Ic.chevD className={css.rowChev} aria-hidden />
              </button>
              {expanded === "status" && (
                <div className={css.options}>
                  <div role="group" aria-label="Status" className={css.optList}>
                    {MAP_STATUSES.map((x) => {
                      const on = statuses.includes(x);
                      return (
                        <button key={x} type="button" role="checkbox" aria-checked={on} className={css.opt}
                          onClick={() => toggleStatus(x)}>
                          <StatusDot status={x} />
                          <span className={css.optLabel}>{STATUS_LABELS[x]}</span>
                          <span className={s.optCount}>{statusCounts[x] ?? 0}</span>
                          <span className={s.tickBox}>{on && <Ic.check className={css.tick} aria-hidden />}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
            <div className={`${css.row} ${expanded === "range" ? css.rowOpen : ""}`}>
              <button type="button" className={css.rowHead} aria-expanded={expanded === "range"}
                onClick={() => setExpanded(expanded === "range" ? null : "range")}>
                <span className={css.rowLabel}>Status changed</span>
                <span className={`${css.rowValue} ${rangeOn ? css.rowValueOn : ""}`}>{rangeLabel}</span>
                <Ic.chevD className={css.rowChev} aria-hidden />
              </button>
              {expanded === "range" && (
                <div className={css.options}>
                  <div role="radiogroup" aria-label="Status changed" className={css.optList}>
                    {RANGES.map((r) => {
                      const on = !custom && state.t === r.key;
                      return (
                        <button key={r.key} type="button" role="radio" aria-checked={on} className={css.opt}
                          onClick={() => { setCustom(false); go({ t: r.key, from: undefined, to: undefined }); }}>
                          <span className={css.optLabel}>{r.label}</span>
                          {on && <Ic.check className={css.tick} aria-hidden />}
                        </button>
                      );
                    })}
                    <button type="button" role="radio" aria-checked={custom} className={css.opt} onClick={() => setCustom(true)}>
                      <span className={css.optLabel}>Custom</span>
                      {custom && <Ic.check className={css.tick} aria-hidden />}
                    </button>
                  </div>
                  {custom && (
                    <form className={s.customRange}
                      onSubmit={(e) => { e.preventDefault(); if (from || to) go({ t: "custom", from: from || undefined, to: to || undefined }); }}>
                      <input type="date" className="input" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} />
                      <span className="text-xs muted">to</span>
                      <input type="date" className="input" aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} />
                      <button type="submit" className="btn sm" disabled={!from && !to}>Apply</button>
                    </form>
                  )}
                </div>
              )}
            </div>
            {pickRows.map((r) => (
              <div key={r.key} className={`${css.row} ${expanded === r.key ? css.rowOpen : ""}`}>
                <button type="button" className={css.rowHead} aria-expanded={expanded === r.key}
                  onClick={() => setExpanded(expanded === r.key ? null : r.key)}>
                  <span className={css.rowLabel}>{r.label}</span>
                  <span className={`${css.rowValue} ${r.value !== null ? css.rowValueOn : ""}`}>{pickText(r)}</span>
                  <Ic.chevD className={css.rowChev} aria-hidden />
                </button>
                {expanded === r.key && (
                  <div className={css.options}>
                    <div role="radiogroup" aria-label={r.label} className={css.optList}>
                      {[{ value: "", label: "Any" }, ...r.options].map((o) => {
                        const on = (r.value ?? "") === o.value;
                        return (
                          <button key={o.value} type="button" role="radio" aria-checked={on} className={css.opt}
                            onClick={() => { r.set(o.value || null); setExpanded(null); }}>
                            <span className={css.optLabel}>{o.label}</span>
                            {on && <Ic.check className={css.tick} aria-hidden />}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
        <div className={css.foot}>
          <button type="button" className={`btn primary ${css.done}`} onClick={() => close()}>
            {areaCount === 1 ? "Show 1 area" : `Show ${areaCount} areas`}
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className={s.controls}>
      <Dropdown size="sm" ariaLabel="View" value={state.v} options={VIEW_OPTIONS}
        onChange={(v) => switchView(() => go({ v: v as MapView }), v)} />
      {!arrHidden && <Dropdown size="sm" ariaLabel="Size" value={state.by} options={SIZE_OPTIONS}
        onChange={(v) => go({ by: v as SizeBy })} />}
      <div ref={rootRef} className={css.root} onKeyDown={onKey} id={id}>
        <button ref={btnRef} type="button" className={`dd-trigger sm ${css.trigger} ${open ? css.triggerOpen : ""}`}
          aria-haspopup="dialog" aria-expanded={open}
          aria-label={`Filter${count ? `, ${count} on` : ""}`}
          onClick={() => (open ? close() : setOpen(true))}>
          <Ic.filter className={css.triggerIcon} aria-hidden />
          <span className={css.triggerText}>Filter</span>
          {count > 0 && <span className={css.badge} aria-hidden>{count}</span>}
          <Ic.chevD className="dd-chev" aria-hidden />
        </button>
        {count > 0 && (
          <div className={css.chips}>
            {statusOn && (
              <button type="button" className={css.chip} onClick={resetStatus} aria-label={`Remove filter Status: ${statusText}`}>
                <span className={css.chipKey}>Status</span>
                <span className={css.chipVal}>{statusText}</span>
                <Ic.x className={css.chipX} aria-hidden />
              </button>
            )}
            {rangeOn && (
              <button type="button" className={css.chip} onClick={resetRange} aria-label={`Remove filter Status changed: ${rangeLabel}`}>
                <span className={css.chipKey}>Changed</span>
                <span className={css.chipVal}>{rangeLabel}</span>
                <Ic.x className={css.chipX} aria-hidden />
              </button>
            )}
            {pickOn.map((r) => (
              <button key={r.key} type="button" className={css.chip} onClick={() => r.set(null)} aria-label={`Remove filter ${r.label}: ${pickText(r)}`}>
                <span className={css.chipKey}>{r.label}</span>
                <span className={css.chipVal}>{pickText(r)}</span>
                <Ic.x className={css.chipX} aria-hidden />
              </button>
            ))}
          </div>
        )}
        {open && (sheet ? createPortal(panel, document.body) : panel)}
      </div>
    </div>
  );
}
