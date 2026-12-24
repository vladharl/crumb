"use client";

import { useEffect, useRef, useState } from "react";
import { Btn, DatePicker, Dropdown, Ic } from "@crumb/ui";
import { MultiPick } from "@/components/MultiPick";
import {
  canAdd, countsDays, DAY_WINDOWS, EMPTY, isGroup, money, newCond, opOf, opsFor, readMoney, withOp, writeFilter,
  type Cond, type Field, type Group, type Join, type Query, type Value,
} from "@/lib/views/query";
import { Popover } from "./Popover";
import css from "./views.module.css";

const JOINS = [{ value: "and", label: "and" }, { value: "or", label: "or" }];

/** The filter builder: one row per condition, joined by "and" or "or", with groups one level deep. */
export function FilterButton({ q, fields, count, onChange, shown, total, open, onOpen }: {
  q: Query;
  /** The fields this person can use. A condition on any other stays, unseen. */
  fields: readonly Field[];
  /** Conditions that are on. */
  count: number;
  /** `replace`: part of the change before it, so no new step in the history. */
  onChange: (q: Query, replace: boolean) => void;
  shown: number;
  total: number;
  open: boolean;
  onOpen: (open: boolean) => void;
}) {
  // The rows as they are being made. Only whole ones reach the URL, so a row
  // waiting for its value lives here.
  const first = fields[0]!;
  const blank = (): Query => ({ join: "and", of: [newCond(first)] });
  const [now, setNow] = useState<Query>(q);
  const sent = useRef<string[]>([]);
  const key = writeFilter(q);
  // Undo, Back or another view brings its own rows. The URL catching up with
  // what was just typed does not.
  useEffect(() => {
    const at = sent.current.indexOf(key);
    if (at >= 0) sent.current.splice(0, at + 1);
    else if (key !== writeFilter(now)) setNow(q);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  // An open filter has a row to fill in. The changes made in one go are one step Back.
  const stepped = useRef(false);
  useEffect(() => {
    stepped.current = false;
    if (open && !now.of.length) setNow(blank());
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  function change(next: Query) {
    setNow(next);
    const k = writeFilter(next);
    if (k === (sent.current.at(-1) ?? key)) return;
    sent.current.push(k);
    onChange(next, stepped.current);
    stepped.current = true;
  }

  const set = (of: Query["of"], join: Join = now.join) => change({ join, of });
  const swap = (i: number, p: Cond | Group | null) => set(now.of.flatMap((x, k) => (k !== i ? [x] : p === null || (isGroup(p) && !p.of.length) ? [] : [p])));
  const usable = (c: Cond) => fields.some(f => f.id === c.f);
  // Rows on a field this person can't use (ARR) keep their place and don't show.
  const seen = now.of.map((p, i) => ({ p, i })).filter(({ p }) => (isGroup(p) ? p.of.some(usable) : usable(p)));
  const joiner = (at: number, join: Join, onJoin: (j: Join) => void) =>
    at === 0 ? <span className={css.lead}>Where</span>
    : at === 1 ? <Dropdown floating size="sm" className={css.join} ariaLabel="And or or" value={join} options={JOINS} onChange={v => onJoin(v as Join)} />
    : <span className={css.lead}>{join}</span>;
  const full = !canAdd(now);

  return (
    <Popover
      open={open} onOpen={onOpen} width={680} title="Filter"
      label={`Filter${count ? `, ${count} on` : ""}`}
      button={<><Ic.filter className={css.icon} aria-hidden /><span className={css.word}>Filter</span>{count > 0 && <span className={css.badge} aria-hidden>{count}</span>}</>}
      action={<button type="button" className={css.link} disabled={!key} onClick={() => { change(EMPTY); setNow(blank()); }}>Clear</button>}
      foot={<>
        <button type="button" className={css.link} disabled={full} onClick={() => set([...now.of, newCond(first)])}><Ic.plus aria-hidden />Add filter</button>
        <button type="button" className={css.link} disabled={full} onClick={() => set([...now.of, { join: "or", of: [newCond(first)] }])}><Ic.plus aria-hidden />Add group</button>
        <span className={css.count} aria-live="polite">{shown} of {total}</span>
        <Btn variant="primary" className={css.done} onClick={() => onOpen(false)}>Show {shown}</Btn>
      </>}
    >
      <div className={css.rows}>
        {seen.map(({ p, i }, at) => {
          const lead = joiner(at, now.join, j => set(now.of, j));
          if (!isGroup(p)) return <Row key={i} lead={lead} c={p} fields={fields} onChange={c => swap(i, c)} />;
          const rows = p.of.map((c, k) => ({ c, k })).filter(({ c }) => usable(c));
          return (
            <div key={i} className={css.row}>
              {lead}
              <div className={css.group} role="group" aria-label="Group">
                {rows.map(({ c, k }, n) => (
                  <Row key={k} c={c} fields={fields} lead={joiner(n, p.join, join => swap(i, { ...p, join }))}
                    onChange={x => swap(i, { ...p, of: p.of.flatMap((y, m) => (m !== k ? [y] : x ? [x] : [])) })} />
                ))}
                <button type="button" className={css.link} disabled={full} onClick={() => swap(i, { ...p, of: [...p.of, newCond(first)] })}><Ic.plus aria-hidden />Add to this group</button>
              </div>
            </div>
          );
        })}
      </div>
    </Popover>
  );
}

function Row({ lead, c, fields, onChange }: { lead: React.ReactNode; c: Cond; fields: readonly Field[]; onChange: (c: Cond | null) => void }) {
  const field = fields.find(f => f.id === c.f)!;
  const ops = opsFor(field.kind);
  const say = (f: Field) => (fields.some(x => x !== f && x.label === f.label) ? `${f.label} (${f.group.toLowerCase()})` : f.label);
  return (
    <div className={css.row}>
      {lead}
      <div className={css.cond}>
        <Dropdown floating size="sm" className={css.field} ariaLabel="Field" value={c.f} searchable={fields.length > 8}
          options={fields.map(f => ({ value: f.id, label: say(f) }))}
          onChange={id => { if (id !== c.f) onChange(newCond(fields.find(f => f.id === id)!)); }} />
        <Dropdown floating size="sm" className={css.op} ariaLabel="Condition" value={c.op}
          options={ops.map(o => ({ value: o.value, label: o.label }))} onChange={op => onChange(withOp(c, field, op))} />
        <ValueInput c={c} field={field} onChange={v => onChange({ ...c, v })} />
      </div>
      <button type="button" className={css.remove} aria-label={`Remove ${field.label}`} onClick={() => onChange(null)}><Ic.x aria-hidden /></button>
    </div>
  );
}

function ValueInput({ c, field, onChange }: { c: Cond; field: Field; onChange: (v: Value) => void }) {
  const needs = opOf(field.kind, c.op)?.needs;
  if (!needs) return null;
  if (needs === "picks") {
    const options = field.options ?? [];
    return <div className={css.value}><MultiPick floating align="start" size="sm" ariaLabel={field.label} none="Pick" searchable={options.length > 8} options={options} value={Array.isArray(c.v) ? c.v : []} onChange={onChange} /></div>;
  }
  if (needs === "day") return <DatePicker floating size="sm" className={css.value} ariaLabel={field.label} value={typeof c.v === "string" ? c.v : ""} onChange={onChange} />;
  if (countsDays(field.kind, c.op)) {
    const n = typeof c.v === "number" ? c.v : 90;
    const windows = [...new Set([...DAY_WINDOWS, n])].sort((a, b) => a - b);
    return <Dropdown floating size="sm" className={css.value} ariaLabel="Days" value={String(n)} options={windows.map(d => ({ value: String(d), label: `${d} days` }))} onChange={v => onChange(Number(v))} />;
  }
  return <Typed key={`${c.f} ${needs}`} label={field.label} kind={needs === "text" ? "text" : field.kind === "money" ? "money" : "number"} value={c.v} onChange={onChange} />;
}

/** What is typed counts as soon as it reads as an amount, a number or a word. */
function Typed({ label, kind, value, onChange }: { label: string; kind: "text" | "money" | "number"; value: Value; onChange: (v: Value) => void }) {
  const say = (v: Value) => (v === null ? "" : kind === "money" && typeof v === "number" ? money(v) : String(v));
  const [text, setText] = useState(() => say(value));
  const read = (s: string): Value | undefined => {
    if (kind === "text") return s.slice(0, 100);
    if (!s.trim()) return null;
    const n = kind === "money" ? readMoney(s) : /^\d{1,9}$/.test(s.trim()) ? Number(s) : null;
    return n ?? undefined;
  };
  const bad = read(text) === undefined;
  // Undo, or another view, brings its own value.
  useEffect(() => { if (read(text) !== value) setText(say(value)); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <input
      className={`input ${css.value} ${css.typed}`} aria-label={label} aria-invalid={bad || undefined}
      placeholder={kind === "money" ? "$100k" : kind === "number" ? "10" : "Word"} inputMode={kind === "number" ? "numeric" : undefined}
      value={text} maxLength={100}
      onChange={e => { setText(e.target.value); const v = read(e.target.value); if (v !== undefined) onChange(v); }}
      onBlur={() => setText(say(value))}
    />
  );
}
