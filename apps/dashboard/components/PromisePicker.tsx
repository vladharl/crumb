"use client";

import { useState } from "react";
import { Dropdown } from "@crumb/ui";
import { dayOf, promiseLabel, type PromiseOn } from "@/lib/promise";

const DAY = 86_400_000;
const NONE = "__none";
const PICK = "__pick";

/** When to remind the team to write to the customer again. */
export function PromisePicker({ value, onChange, disabled, words = "", wide = false }: {
  value: PromiseOn | null;
  onChange: (v: PromiseOn | null) => void;
  disabled?: boolean;
  /** Said before each choice where nothing beside the menu names it. */
  words?: string;
  /** Fills its row, like the menus around it. */
  wide?: boolean;
}) {
  const [picking, setPicking] = useState(false);
  const now = Date.now();
  const say = (s: string) => (words ? `${words} ${s.charAt(0).toLowerCase()}${s.slice(1)}` : s);
  const days = ([[1, "Tomorrow"], [3, "In 3 days"], [7, "In a week"], [14, "In 2 weeks"]] as const)
    .map(([n, label]) => ({ value: dayOf(now + n * DAY), label: say(label), hint: promiseLabel(dayOf(now + n * DAY)) }));
  const other = value && value !== "ship" && !days.some((d) => d.value === value)
    ? [{ value, label: say(`${words ? "on " : ""}${promiseLabel(value)}`) }] : [];
  if (picking) {
    return (
      <input
        type="date" className="input" style={{ width: "auto", padding: "4px 8px" }} aria-label="Remind me on" autoFocus
        min={dayOf(now)} disabled={disabled}
        onChange={(e) => { if (e.target.value && e.target.value >= dayOf(now)) onChange(e.target.value); }}
        onBlur={() => setPicking(false)}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); setPicking(false); } }}
      />
    );
  }
  return (
    <Dropdown
      size="sm"
      ariaLabel="Remind me to write back"
      className={wide ? undefined : "dd-inline"}
      buttonStyle={wide ? undefined : { width: "auto" }}
      value={value ?? NONE}
      disabled={disabled}
      onChange={(v) => (v === PICK ? setPicking(true) : onChange(v === NONE ? null : v))}
      options={[
        { value: NONE, label: "No reminder" },
        { value: "ship", label: say("When it ships") },
        ...days,
        ...other,
        { value: PICK, label: "Pick a day…" },
      ]}
    />
  );
}
