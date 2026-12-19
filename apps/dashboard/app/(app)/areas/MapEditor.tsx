"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { saveProductMap, type MapNodeInput } from "./actions";
import { useToast } from "@/components/toast";
import s from "./editor.module.css";

// The map as an outline you type into. Themes hold areas; two levels only.
//   Enter        new row below          Tab / Shift+Tab   indent / outdent
//   Backspace    on an empty row, remove it
//   Alt+↑ / ↓    move                   ⌘Z / ⌘⇧Z          undo / redo
// Rows also drag by their handle. Every change saves itself after a beat.

export type EditorArea = { id: string; name: string; count: number };
export type EditorTheme = { id: string; name: string; count: number; areas: EditorArea[] };
type Focus = { id: string; at: "start" | "end" } | null;
type Save = "saved" | "saving" | "error";

const uid = () => crypto.randomUUID();
const clone = (t: EditorTheme[]) => t.map((x) => ({ ...x, areas: x.areas.map((a) => ({ ...a })) }));

function flatten(themes: EditorTheme[]): MapNodeInput[] {
  let pos = 0;
  return themes.flatMap((t) => [
    { id: t.id, parentId: null, name: t.name, position: pos++ },
    ...t.areas.map((a) => ({ id: a.id, parentId: t.id, name: a.name, position: pos++ })),
  ]);
}

// Where a node sits: theme index, and area index (-1 for the theme row).
function locate(themes: EditorTheme[], id: string): [number, number] {
  for (let ti = 0; ti < themes.length; ti++) {
    if (themes[ti]!.id === id) return [ti, -1];
    const ai = themes[ti]!.areas.findIndex((a) => a.id === id);
    if (ai >= 0) return [ti, ai];
  }
  return [-1, -1];
}

// Rows in reading order, for focus moves.
const order = (themes: EditorTheme[]) => themes.flatMap((t) => [t.id, ...t.areas.map((a) => a.id)]);

export function MapEditor({ initial }: { initial: EditorTheme[] }) {
  const toast = useToast();
  const [themes, setThemes] = useState<EditorTheme[]>(() => initial.length ? initial : [{ id: uid(), name: "", count: 0, areas: [] }]);
  const past = useRef<EditorTheme[][]>([]);
  const future = useRef<EditorTheme[][]>([]);
  const typingIn = useRef<string | null>(null);
  const inputs = useRef(new Map<string, HTMLInputElement>());
  const [focus, setFocus] = useState<Focus>(null);
  const [save, setSave] = useState<Save>("saved");
  const [drag, setDrag] = useState<{ id: string; over: string | null } | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>();
  const first = useRef(true);

  // Structural edits snapshot first, so ⌘Z steps back one action.
  const commit = useCallback((next: EditorTheme[], f?: Focus) => {
    setThemes((prev) => { past.current.push(clone(prev)); future.current = []; return next; });
    typingIn.current = null;
    if (f !== undefined) setFocus(f);
  }, []);

  // Autosave, debounced. A failed save retries on the next change, and the status says so.
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    setSave("saving");
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(async () => {
      const r = await saveProductMap(flatten(themes)).catch(() => ({ ok: false as const, error: "network" }));
      setSave(r.ok ? "saved" : "error");
    }, 450);
    return () => clearTimeout(saveTimer.current);
  }, [themes]);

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
    const next = clone(themes);
    const [ti, ai] = locate(next, id);
    if (ti < 0) return;
    if (ai < 0) next[ti]!.name = name; else next[ti]!.areas[ai]!.name = name;
    setThemes(next);
  };

  const remove = (id: string) => {
    const next = clone(themes);
    const [ti, ai] = locate(next, id);
    if (ti < 0) return;
    const rows = order(themes);
    const prevId = rows[rows.indexOf(id) - 1] ?? null;
    let label = "", count = 0;
    if (ai < 0) {
      const t = next[ti]!;
      label = t.name; count = t.count + t.areas.reduce((n, a) => n + a.count, 0);
      next.splice(ti, 1);
    } else {
      const a = next[ti]!.areas[ai]!;
      label = a.name; count = a.count;
      next[ti]!.areas.splice(ai, 1);
    }
    if (!next.length) next.push({ id: uid(), name: "", count: 0, areas: [] });
    commit(next, prevId ? { id: prevId, at: "end" } : { id: next[0]!.id, at: "end" });
    if (label.trim()) {
      toast.show({
        message: count ? `Removed ${label}. ${count} request${count === 1 ? " is" : "s are"} off the map now.` : `Removed ${label}.`,
        action: { label: "Undo", onClick: undo },
      });
    }
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>, id: string) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); return; }
    const next = clone(themes);
    const [ti, ai] = locate(next, id);
    if (ti < 0) return;
    const t = next[ti]!;
    const rows = order(themes);
    const at = rows.indexOf(id);

    if (e.key === "Enter") {
      e.preventDefault();
      const fresh = { id: uid(), name: "", count: 0 };
      // A theme with areas opens a new first area; otherwise a sibling below.
      if (ai < 0 && t.areas.length) t.areas.unshift(fresh);
      else if (ai < 0) next.splice(ti + 1, 0, { ...fresh, areas: [] });
      else t.areas.splice(ai + 1, 0, fresh);
      commit(next, { id: fresh.id, at: "start" });
    } else if (e.key === "Tab" && !e.shiftKey) {
      e.preventDefault();
      // Indent a theme: it becomes the last area of the theme above, with its areas after it.
      if (ai < 0 && ti > 0) {
        const above = next[ti - 1]!;
        above.areas.push({ id: t.id, name: t.name, count: t.count }, ...t.areas);
        next.splice(ti, 1);
        commit(next, { id, at: "end" });
      }
    } else if (e.key === "Tab" && e.shiftKey) {
      e.preventDefault();
      // Outdent an area: it becomes a theme, taking the areas below it.
      if (ai >= 0) {
        const a = t.areas[ai]!;
        const below = t.areas.splice(ai + 1);
        t.areas.splice(ai, 1);
        next.splice(ti + 1, 0, { id: a.id, name: a.name, count: a.count, areas: below });
        commit(next, { id, at: "end" });
      }
    } else if (e.key === "Backspace" && e.currentTarget.value === "") {
      if (ai >= 0 || !t.areas.length) { e.preventDefault(); remove(id); }
    } else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      const dir = e.key === "ArrowUp" ? -1 : 1;
      if (ai < 0) {
        const to = ti + dir;
        if (to < 0 || to >= next.length) return;
        [next[ti], next[to]] = [next[to]!, next[ti]!];
      } else {
        const to = ai + dir;
        if (to >= 0 && to < t.areas.length) [t.areas[ai], t.areas[to]] = [t.areas[to]!, t.areas[ai]!];
        else if (dir < 0 && ti > 0) next[ti - 1]!.areas.push(t.areas.splice(ai, 1)[0]!);
        else if (dir > 0 && ti < next.length - 1) next[ti + 1]!.areas.unshift(t.areas.splice(ai, 1)[0]!);
        else return;
      }
      commit(next, { id, at: "end" });
    } else if (e.key === "ArrowUp" && at > 0) {
      e.preventDefault(); setFocus({ id: rows[at - 1]!, at: "end" });
    } else if (e.key === "ArrowDown" && at < rows.length - 1) {
      e.preventDefault(); setFocus({ id: rows[at + 1]!, at: "end" });
    }
  };

  // Drop `dragId` before `overId` (or into a theme, when an area lands on its row).
  const drop = (dragId: string, overId: string) => {
    if (dragId === overId) return;
    const next = clone(themes);
    const [dti, dai] = locate(next, dragId);
    const [oti, oai] = locate(next, overId);
    if (dti < 0 || oti < 0) return;
    if (dai < 0) {
      // A theme moves among themes, before the theme of whatever it landed on.
      const [moved] = next.splice(dti, 1);
      const to = next.findIndex((x) => x.id === themes[oti]!.id);
      next.splice(to < 0 ? next.length : to, 0, moved!);
    } else {
      const [moved] = next[dti]!.areas.splice(dai, 1);
      const [ti2, ai2] = locate(next, overId);
      if (ai2 < 0) next[ti2]!.areas.unshift(moved!);
      else next[ti2]!.areas.splice(ai2, 0, moved!);
    }
    commit(next);
  };

  const addTheme = () => {
    const fresh = { id: uid(), name: "", count: 0, areas: [] };
    commit([...clone(themes), fresh], { id: fresh.id, at: "start" });
  };
  const addArea = (themeId: string) => {
    const next = clone(themes);
    const fresh = { id: uid(), name: "", count: 0 };
    next[locate(next, themeId)[0]]!.areas.push(fresh);
    commit(next, { id: fresh.id, at: "start" });
  };

  const total = useMemo(() => themes.reduce((n, t) => n + t.areas.length, 0), [themes]);

  const row = (id: string, name: string, count: number, kind: "theme" | "area", themeId: string) => (
    <div
      key={id}
      className={`${s.row} ${kind === "theme" ? s.theme : s.area} ${drag?.over === id ? s.over : ""} ${drag?.id === id ? s.dragging : ""}`}
      onDragOver={(e) => { if (drag) { e.preventDefault(); if (drag.over !== id) setDrag({ ...drag, over: id }); } }}
      onDrop={(e) => { e.preventDefault(); if (drag) drop(drag.id, id); setDrag(null); }}
    >
      <span
        className={s.handle}
        draggable
        onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", id); setDrag({ id, over: null }); }}
        onDragEnd={() => setDrag(null)}
        aria-hidden
      >⋮⋮</span>
      <input
        ref={(el) => { if (el) inputs.current.set(id, el); else inputs.current.delete(id); }}
        className={s.input}
        value={name}
        placeholder={kind === "theme" ? "Theme" : "Area"}
        aria-label={kind === "theme" ? "Theme name" : "Area name"}
        maxLength={80}
        onChange={(e) => rename(id, e.target.value)}
        onKeyDown={(e) => onKey(e, id)}
      />
      {count > 0 && <span className={s.count} title={`${count} open request${count === 1 ? "" : "s"}`}>{count}</span>}
      {kind === "theme" && <button type="button" className={s.ghost} onClick={() => addArea(themeId)} aria-label={`Add an area to ${name || "this theme"}`}>+ Area</button>}
      <button type="button" className={s.ghost} onClick={() => remove(id)} aria-label={`Remove ${name || "this row"}`}>✕</button>
    </div>
  );

  return (
    <div className={s.editor}>
      <div className={s.bar}>
        <span className="text-xs muted">{themes.length} theme{themes.length === 1 ? "" : "s"} · {total} area{total === 1 ? "" : "s"}</span>
        <span className={`${s.status} ${save === "error" ? s.err : ""}`} role="status">
          {save === "saving" ? "Saving…" : save === "error" ? "Not saved. Retrying on the next change." : "Saved"}
        </span>
      </div>
      <div className={s.list}>
        {themes.map((t) => (
          <div key={t.id} className={s.group}>
            {row(t.id, t.name, t.count, "theme", t.id)}
            {t.areas.map((a) => row(a.id, a.name, a.count, "area", t.id))}
          </div>
        ))}
      </div>
      <div className={s.foot}>
        <button type="button" className="btn sm" onClick={addTheme}>+ Theme</button>
        <span className="text-xs muted-2">Enter new row · Tab indent · Shift+Tab outdent · Alt+↑↓ move · ⌘Z undo</span>
      </div>
    </div>
  );
}
