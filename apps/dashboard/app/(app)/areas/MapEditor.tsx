"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { saveProductMap } from "./actions";
import { dropRows, flatten, indentRows, MAX_DEPTH, moveRows, outdentRows, subtreeEnd, type EditorRow } from "@/lib/map-outline";
export type { EditorRow } from "@/lib/map-outline";
import { useToast } from "@/components/toast";
import { tick } from "@/lib/haptics";
import s from "./editor.module.css";

// The map as an outline you type into: themes hold areas, areas hold
// sub-areas (three levels at most).
//   Enter        new row below          Tab / Shift+Tab   indent / outdent
//   Backspace    on an empty row, remove it
//   Alt+↑ / ↓    move                   ⌘Z / ⌘⇧Z          undo / redo
// A row moves with everything under it. Rows also drag by their handle
// (mouse, pen or touch): the row lifts into a ghost under the pointer, the
// rows part where it will land, and on release it glides into place. Escape
// puts it back. Every change saves itself after a beat.

type Focus = { id: string; at: "start" | "end" } | null;
type Save = "saved" | "saving" | "error";
const KIND = ["Area", "Sub-area", "Sub-area"] as const;
const uid = () => crypto.randomUUID();
const clone = (r: EditorRow[]) => r.map((x) => ({ ...x }));

export function MapEditor({ initial }: { initial: EditorRow[] }) {
  const toast = useToast();
  const [themes, setThemes] = useState<EditorRow[]>(() => initial.length ? initial : [{ id: uid(), name: "", count: 0, depth: 0 }]);
  const past = useRef<EditorRow[][]>([]);
  const future = useRef<EditorRow[][]>([]);
  const typingIn = useRef<string | null>(null);
  const inputs = useRef(new Map<string, HTMLInputElement>());
  const [focus, setFocus] = useState<Focus>(null);
  const [save, setSave] = useState<Save>("saved");
  // The row being dragged, the row it will land before, and its height (the gap).
  const [drag, setDrag] = useState<{ id: string; over: string | null; h: number } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const first = useRef(true);

  // Structural edits snapshot first, so ⌘Z steps back one action.
  const commit = useCallback((next: EditorRow[], f?: Focus) => {
    setThemes((prev) => { past.current.push(clone(prev)); future.current = []; return next; });
    typingIn.current = null;
    if (f !== undefined) setFocus(f);
  }, []);

  // The areas this tab has saved or was given. Only these can go in a save, so
  // an area a teammate added meanwhile stays.
  const known = useRef(new Set(initial.map((r) => r.id)));
  const unsaved = useRef<EditorRow[] | null>(null);
  const saveNow = useCallback(async () => {
    clearTimeout(saveTimer.current);
    const rows = unsaved.current;
    if (!rows) return;
    unsaved.current = null;
    const before = [...known.current];
    for (const r of rows) known.current.add(r.id);
    const r = await saveProductMap(flatten(rows), before).catch(() => ({ ok: false as const, error: "network" }));
    if (r.ok) setSave(unsaved.current ? "saving" : "saved");
    // Kept for leaving the page, unless a newer edit already waits.
    else { unsaved.current ??= rows; setSave("error"); }
  }, []);

  // Autosave, debounced. A failed save retries on the next change, and the status says so.
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    setSave("saving");
    unsaved.current = themes;
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(saveNow, 450);
  }, [themes, saveNow]);

  // Leaving inside that wait saves at once instead of dropping the last edit.
  useEffect(() => {
    const hidden = () => { if (document.visibilityState === "hidden") void saveNow(); };
    document.addEventListener("visibilitychange", hidden);
    return () => { document.removeEventListener("visibilitychange", hidden); void saveNow(); };
  }, [saveNow]);

  useLayoutEffect(() => {
    if (!focus) return;
    const el = inputs.current.get(focus.id);
    if (el) { el.focus(); const at = focus.at === "end" ? el.value.length : 0; el.setSelectionRange(at, at); }
    setFocus(null);
  }, [focus, themes]);

  const undo = () => {
    const prev = past.current.pop();
    if (!prev) return;
    setThemes((cur) => { future.current.push(clone(cur)); return prev; });
    typingIn.current = null;
  };
  const redo = () => {
    const next = future.current.pop();
    if (!next) return;
    setThemes((cur) => { past.current.push(clone(cur)); return next; });
    typingIn.current = null;
  };

  const rename = (id: string, name: string) => {
    // One undo step per field you type in, not per keystroke.
    if (typingIn.current !== id) { past.current.push(clone(themes)); future.current = []; typingIn.current = id; }
    setThemes(themes.map((r) => (r.id === id ? { ...r, name } : r)));
  };

  const remove = (id: string) => {
    const i = themes.findIndex((r) => r.id === id);
    if (i < 0) return;
    const end = subtreeEnd(themes, i);
    const label = themes[i]!.name;
    const count = themes.slice(i, end).reduce((n, r) => n + r.count, 0);
    const prevId = themes[i - 1]?.id ?? null;
    const next = [...themes.slice(0, i), ...themes.slice(end)];
    if (!next.length) next.push({ id: uid(), name: "", count: 0, depth: 0 });
    commit(next, prevId ? { id: prevId, at: "end" } : { id: next[0]!.id, at: "end" });
    if (label.trim()) {
      toast.show({
        message: count ? `Removed ${label}. ${count} request${count === 1 ? " is" : "s are"} off the map now.` : `Removed ${label}.`,
        action: { label: "Undo", onClick: undo },
      });
    }
  };

  const apply = (next: EditorRow[] | null, id: string) => { if (next) commit(next, { id, at: "end" }); };
  const indent = (id: string) => apply(indentRows(themes, id), id);
  const outdent = (id: string) => apply(outdentRows(themes, id), id);
  const move = (id: string, dir: -1 | 1) => apply(moveRows(themes, id, dir), id);

  // The row being edited, for the touch toolbar.
  const [editing, setEditing] = useState<string | null>(null);

  const onKey = (e: KeyboardEvent<HTMLInputElement>, id: string) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); return; }
    const i = themes.findIndex((r) => r.id === id);
    if (i < 0) return;
    const r = themes[i]!;
    const hasKids = (themes[i + 1]?.depth ?? -1) > r.depth;
    const rows = themes.map((x) => x.id);
    const at = i;

    if (e.key === "Enter") {
      e.preventDefault();
      // A row with children opens a new first child; otherwise a sibling below.
      const fresh = { id: uid(), name: "", count: 0, depth: hasKids ? r.depth + 1 : r.depth };
      const next = [...themes];
      next.splice(i + 1, 0, fresh);
      commit(next, { id: fresh.id, at: "start" });
    } else if (e.key === "Tab" && !e.shiftKey) {
      e.preventDefault();
      indent(id);
    } else if (e.key === "Tab" && e.shiftKey) {
      e.preventDefault();
      outdent(id);
    } else if (e.key === "Backspace" && e.currentTarget.value === "") {
      if (!hasKids) { e.preventDefault(); remove(id); }
    } else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      move(id, e.key === "ArrowUp" ? -1 : 1);
    } else if (e.key === "ArrowUp" && at > 0) {
      e.preventDefault(); setFocus({ id: rows[at - 1]!, at: "end" });
    } else if (e.key === "ArrowDown" && at < rows.length - 1) {
      e.preventDefault(); setFocus({ id: rows[at + 1]!, at: "end" });
    }
  };

  const drop = (dragId: string, overId: string) => {
    const next = dropRows(themes, dragId, overId);
    if (next) commit(next);
  };

  // Pointer drag by the handle. Touch starts at once: the handle is only for
  // dragging (touch-action: none), so it never steals a scroll.
  const startDrag = (e: React.PointerEvent<HTMLElement>, id: string) => {
    if (!e.isPrimary || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.preventDefault();
    const row = e.currentTarget.closest<HTMLElement>("[data-row-id]");
    if (!row) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const r0 = row.getBoundingClientRect();
    // The first row after the dragged block: dropping there changes nothing.
    const first = themes[subtreeEnd(themes, themes.findIndex((r) => r.id === id))]?.id ?? null;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let ghost: HTMLElement | null = null;
    const di = themes.findIndex((r) => r.id === id);
    const moving = new Set(themes.slice(di, subtreeEnd(themes, di)).map((r) => r.id));
    let over: string | null = first;

    const lift = () => {
      const g = row.cloneNode(true) as HTMLElement;
      g.removeAttribute("data-row-id");
      g.className = `${row.className} ${s.lift}`;
      g.setAttribute("aria-hidden", "true");
      g.querySelectorAll("input, button").forEach((n) => n.setAttribute("tabindex", "-1"));
      Object.assign(g.style, { left: `${r0.left}px`, top: `${r0.top}px`, width: `${r0.width}px`, marginTop: "0" });
      document.body.appendChild(g);
      ghost = g;
      // The gap starts where the row was, so nothing moves until the pointer does.
      setDrag({ id, over, h: r0.height });
      document.documentElement.classList.add("card-dragging");
      tick();
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      if (!ghost) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < (e.pointerType === "mouse" ? 5 : 3)) return;
        lift();
      }
      ghost!.style.transform = `translate(${ev.clientX - x0}px, ${ev.clientY - y0}px)`;
      // Between rows (in the gap) the last target holds, so the gap doesn't flicker.
      const hit = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>("[data-row-id]");
      const next = hit && listRef.current?.contains(hit) && !moving.has(hit.dataset.rowId!) ? hit.dataset.rowId! : over;
      if (next !== over) { over = next; setDrag((d) => (d ? { ...d, over: next } : d)); }
    };
    const finish = (commitIt: boolean) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
      const g = ghost;
      if (!g) return;
      const target = commitIt && over && over !== first ? over : null;
      const end = () => {
        g.remove();
        document.documentElement.classList.remove("card-dragging");
        setDrag(null);
        if (target) { tick(); drop(id, target); }
      };
      if (reduce) { end(); return; }
      // Glide into the gap (or back to where it was), then set down.
      let dy = 0;
      if (target) {
        const at = listRef.current?.querySelector<HTMLElement>(`[data-row-id="${target}"]`);
        if (at) dy = at.getBoundingClientRect().top - r0.height - r0.top;
      } else if (over !== first) {
        setDrag((d) => (d ? { ...d, over: first } : d));
      }
      g.classList.add(s.settling);
      g.style.transform = `translate(0px, ${dy}px)`;
      window.setTimeout(end, 180);
    };
    const onUp = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) finish(true); };
    const onCancel = () => finish(false);
    const onKey = (ev: globalThis.KeyboardEvent) => { if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); finish(false); } };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey, true);
  };

  const addTheme = () => {
    const fresh = { id: uid(), name: "", count: 0, depth: 0 };
    commit([...clone(themes), fresh], { id: fresh.id, at: "start" });
  };
  // Add a child at the end of a row's block.
  const addChild = (parentId: string) => {
    const i = themes.findIndex((r) => r.id === parentId);
    if (i < 0 || themes[i]!.depth >= MAX_DEPTH) return;
    const fresh = { id: uid(), name: "", count: 0, depth: themes[i]!.depth + 1 };
    const next = [...themes];
    next.splice(subtreeEnd(themes, i), 0, fresh);
    commit(next, { id: fresh.id, at: "start" });
  };

  const tally = useMemo(() => [0, 1, 2].map((d) => themes.filter((r) => r.depth === d).length), [themes]);
  // The rows that hide while their parent's block is dragged.
  const hidden = useMemo(() => {
    if (!drag) return new Set<string>();
    const i = themes.findIndex((r) => r.id === drag.id);
    return new Set(themes.slice(i, subtreeEnd(themes, i)).map((r) => r.id));
  }, [drag, themes]);

  const row = (r: EditorRow) => {
    const { id, name, count, depth } = r;
    const kind = KIND[depth]!;
    return (
    <div
      key={id}
      data-row-id={id}
      className={`${s.row} ${depth === 0 ? s.theme : depth === 1 ? s.area : s.sub} ${hidden.has(id) ? s.dragging : ""}`}
      style={drag && drag.over === id ? { marginTop: drag.h } : undefined}
    >
      <span
        className={s.handle}
        onPointerDown={(e) => startDrag(e, id)}
        aria-hidden
      >⋮⋮</span>
      <input
        ref={(el) => { if (el) inputs.current.set(id, el); else inputs.current.delete(id); }}
        className={s.input}
        value={name}
        placeholder={kind}
        aria-label={`${kind} name`}
        maxLength={80}
        onChange={(e) => rename(id, e.target.value)}
        onKeyDown={(e) => onKey(e, id)}
        onFocus={() => setEditing(id)}
        onBlur={() => setEditing((cur) => (cur === id ? null : cur))}
      />
      {count > 0 && <span className={s.count} title={`${count} open request${count === 1 ? "" : "s"}`}>{count}</span>}
      {depth < MAX_DEPTH && <button type="button" className={s.ghost} onClick={() => addChild(id)} aria-label={`Add a sub-area to ${name || `this ${kind.toLowerCase()}`}`}>+ {KIND[depth + 1]}</button>}
      {/* A sub-area has no add button; this keeps its count in line with the rows above. */}
      {depth >= MAX_DEPTH && <span className={s.ghost} aria-hidden style={{ visibility: "hidden" }}>+ Sub-area</span>}
      <button type="button" className={s.ghost} onClick={() => remove(id)} aria-label={`Remove ${name || "this row"}`}>✕</button>
    </div>
    );
  };

  // Rows grouped under their theme, for spacing.
  const groups = useMemo(() => {
    const out: EditorRow[][] = [];
    for (const r of themes) { if (r.depth === 0 || !out.length) out.push([]); out[out.length - 1]!.push(r); }
    return out;
  }, [themes]);

  return (
    <div className={s.editor}>
      <div className={s.bar}>
        <span className="text-xs muted">{tally[0]} area{tally[0] === 1 ? "" : "s"} · {tally[1] + tally[2]} sub-area{tally[1] + tally[2] === 1 ? "" : "s"}</span>
        <span className={`${s.status} ${save === "error" ? s.err : ""}`} role="status">
          {save === "saving" ? "Saving…" : save === "error" ? "Not saved. Retrying on the next change." : "Saved"}
        </span>
      </div>
      {/* Touch screens have no Tab or Alt keys: the same moves sit above the keyboard.
          pointerdown keeps focus in the row being edited. */}
      {editing && (() => {
        const r = themes.find((x) => x.id === editing);
        if (!r) return null;
        const keep = (e: { preventDefault(): void }) => e.preventDefault();
        return (
          <div className={s.touchBar} role="toolbar" aria-label="Row">
            <button type="button" onPointerDown={keep} onClick={() => outdent(editing)} disabled={!outdentRows(themes, editing)} aria-label="Move it out one level">⇤</button>
            <button type="button" onPointerDown={keep} onClick={() => indent(editing)} disabled={!indentRows(themes, editing)} aria-label="Put it under the row above">⇥</button>
            <button type="button" onPointerDown={keep} onClick={() => move(editing, -1)} aria-label="Move up">↑</button>
            <button type="button" onPointerDown={keep} onClick={() => move(editing, 1)} aria-label="Move down">↓</button>
            <button type="button" onPointerDown={keep} onClick={undo} aria-label="Undo">↶</button>
            <button type="button" onPointerDown={keep} onClick={redo} aria-label="Redo">↷</button>
          </div>
        );
      })()}
      <div className={s.list} ref={listRef}>
        {groups.map((g) => (
          <div key={g[0]!.id} className={s.group}>{g.map(row)}</div>
        ))}
      </div>
      <div className={s.foot}>
        <button type="button" className="btn sm" onClick={addTheme}>+ Area</button>
        <span className={`text-xs muted-2 ${s.keys}`}>Enter new row · Tab indent · Shift+Tab outdent · Alt+↑↓ move · ⌘Z undo</span>
      </div>
    </div>
  );
}
