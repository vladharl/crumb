"use client";

import { useState } from "react";
import { Dropdown, Ic, Switch } from "@crumb/ui";
import { MultiPick } from "@/components/MultiPick";
import { Popover } from "./Popover";
import css from "./views.module.css";

type Opt = { value: string; label: string };
export type DisplayRow = { label: string; value: string; options: readonly Opt[]; onChange: (v: string) => void };

/** How the page shows its rows: one dropdown per choice, the columns of a table, then any switches. */
export function DisplayMenu({ rows, columns, toggles = [] }: {
  rows: readonly DisplayRow[];
  /** The columns a table can show, and the ids of the ones it does. */
  columns?: { options: readonly Opt[]; value: readonly string[]; onChange: (ids: string[]) => void; onReset?: () => void };
  toggles?: ReadonlyArray<{ label: string; on: boolean; onChange: (on: boolean) => void }>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpen={setOpen} width={300} title="Display" label="Display" button={<><Ic.settings className={css.icon} aria-hidden /><span className={css.word}>Display</span></>}>
      <div className={css.display}>
        {rows.map(r => (
          <div key={r.label} className={css.displayRow}>
            <span>{r.label}</span>
            <Dropdown floating size="sm" ariaLabel={r.label} value={r.value} options={[...r.options]} onChange={r.onChange} />
          </div>
        ))}
        {columns && (
          <div className={css.displayRow}>
            <span>Columns</span>
            <MultiPick floating size="sm" ariaLabel="Columns" none="Request only" searchable={columns.options.length > 12} options={columns.options} value={columns.value} onChange={columns.onChange}
              footer={columns.onReset && { label: "Back to the usual columns", onClick: columns.onReset }} />
          </div>
        )}
        {toggles.map(t => (
          <label key={t.label} className={css.displayRow}>
            <span>{t.label}</span>
            <Switch on={t.on} onClick={() => t.onChange(!t.on)} />
          </label>
        ))}
      </div>
    </Popover>
  );
}
