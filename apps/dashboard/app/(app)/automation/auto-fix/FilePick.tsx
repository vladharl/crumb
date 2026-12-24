"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { DropdownSkeleton, Ic, keepInView } from "@crumb/ui";
import { buildTree, everyNode, markOf, shownNodes, togglePath, type TreeNode } from "@/lib/fix/tree";
import type { RepoTree } from "@/lib/fix/repo";
import { listFixFiles } from "../actions";
import s from "./auto-fix.module.css";

const MAX_FOUND = 100;

// A dropdown with the repository's folders and files to tick. A click on a
// folder opens it, a click on its box picks all of it. Arrows move and open,
// Space or Enter ticks, Escape closes. Picked paths that the tree doesn't show
// stay on top, because they still count.
export function FilePick({ value, onChange, ariaLabel, disabled }: {
  value: readonly string[]; onChange: (next: string[]) => void; ariaLabel: string; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [flip, setFlip] = useState(false);
  const [repo, setRepo] = useState<RepoTree | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [folders, setFolders] = useState<ReadonlySet<string>>(new Set());
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();

  const tree = useMemo(() => (repo ? buildTree(repo.files, repo.folders) : []), [repo]);
  const all = useMemo(() => everyNode(tree), [tree]);
  const known = useMemo(() => new Set(all.map((n) => n.path.toLowerCase())), [all]);
  // What was picked when the list came: a row must not jump away when unticked.
  const [before, setBefore] = useState<readonly string[]>([]);
  const extra = [...new Set([...before, ...value])].filter((p) => !known.has(p.toLowerCase()));
  const q = query.trim().toLowerCase();
  const found = q ? all.filter((n) => n.path.toLowerCase().includes(q)) : null;
  const nodes = found ? found.slice(0, MAX_FOUND) : shownNodes(tree, folders);

  const load = async () => {
    setBefore(value);
    if (loading) return;
    setError(null);
    setLoading(true);
    const r = await listFixFiles().catch(() => ({ ok: false as const, error: "Couldn't load the files from GitHub. Try again in a few minutes." }));
    if (r.ok) setRepo(r.tree); else setError(r.error);
    setLoading(false);
  };
  const close = (focus = true) => { setOpen(false); setQuery(""); if (focus) btn.current?.focus(); };

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) close(false); };
    document.addEventListener("pointerdown", away);
    menu.current?.focus({ preventScroll: true });
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  useLayoutEffect(() => {
    if (!open) return;
    const r = btn.current?.getBoundingClientRect();
    if (r) setFlip(window.innerHeight - r.bottom < 340 && r.top > 340);
    keepInView(menu.current);
  }, [open]);

  const fold = (path: string, to: boolean) => setFolders((f) => { const n = new Set(f); if (to) n.add(path); else n.delete(path); return n; });
  const tick = (path: string) => {
    const m = markOf(path, value);
    if (value.some((v) => v.toLowerCase() === path.toLowerCase()) || (m !== "always" && m !== "folder")) onChange(togglePath(value, path));
  };

  function onKey(e: KeyboardEvent) {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key === "Tab") { close(); return; }
    const rows = Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? []);
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => { e.preventDefault(); rows[Math.max(0, Math.min(rows.length - 1, i))]?.focus(); };
    if (e.key === "ArrowDown") return go(at + 1);
    if (e.key === "ArrowUp") return go(at - 1);
    if (at < 0) return;
    const path = rows[at]!.dataset.path!;
    const state = rows[at]!.getAttribute("aria-expanded");
    if (e.key === "Home") return go(0);
    if (e.key === "End") return go(rows.length - 1);
    if (e.key === " " || e.key === "Enter") { e.preventDefault(); tick(path); }
    if (e.key === "ArrowRight" && state === "false") { e.preventDefault(); fold(path, true); }
    else if (e.key === "ArrowRight" && state === "true") go(at + 1);
    if (e.key === "ArrowLeft" && state === "true") { e.preventDefault(); fold(path, false); }
    else if (e.key === "ArrowLeft" && path.includes("/")) {
      const up = rows.findIndex((r) => r.dataset.path === path.slice(0, path.lastIndexOf("/")));
      if (up >= 0) go(up);
    }
  }

  const row = (path: string, name: string, depth: number, node: TreeNode | null, note?: string) => {
    const mark = markOf(path, value);
    const on = mark !== "off" && mark !== "some";
    // An old pick of something Crumb never changes can still be taken out.
    const locked = mark === "folder" || (mark === "always" && !value.some((v) => v.toLowerCase() === path.toLowerCase()));
    const folder = !!node?.children && !found;
    const box = (e: MouseEvent) => { e.stopPropagation(); tick(path); };
    const text = note ?? (mark === "always" ? "Always protected" : null);
    return (
      <div key={path} role="treeitem" tabIndex={-1} data-path={path} className={`dd-opt ${s.node}`} title={path}
        aria-level={depth + 1} aria-selected={on} aria-checked={mark === "some" ? "mixed" : on} aria-disabled={locked || undefined}
        aria-expanded={folder ? folders.has(path) : undefined}
        style={{ paddingLeft: 8 + depth * 16 }}
        onClick={() => (folder ? fold(path, !folders.has(path)) : tick(path))}>
        {!found && <span className={`${s.fold} ${folder && folders.has(path) ? s.unfolded : ""}`} aria-hidden="true">{folder && <Ic.chevR />}</span>}
        <span className={`${s.box} ${on ? s.boxOn : ""} ${locked ? s.boxLocked : ""}`} aria-hidden="true" onClick={box}>
          <span>{on ? <Ic.check /> : mark === "some" ? <i /> : null}</span>
        </span>
        <span className="dd-opt-label">{name}</span>
        {text && <span className={`text-xs muted ${s.note}`}>{text}</span>}
      </div>
    );
  };

  const summary = value.slice(0, 2).join(", ");
  return (
    <div ref={root} className="dd" style={{ position: "relative" }}>
      <button ref={btn} type="button" className="dd-trigger" aria-haspopup="tree" aria-expanded={open} aria-controls={open ? `${id}-tree` : undefined}
        aria-label={`${ariaLabel}: ${value.join(", ") || "None"}`} disabled={disabled}
        onKeyDown={(e) => { if (!open && e.key === "ArrowDown") { e.preventDefault(); setOpen(true); void load(); } }}
        onClick={() => { if (open) close(); else { setOpen(true); void load(); } }}>
        <span className={`dd-value ${value.length ? "" : "dd-ph"}`} title={value.join("\n") || undefined}>{summary || (disabled ? "None" : "Choose folders or files")}</span>
        {value.length > 2 && <span className="muted">+{value.length - 2}</span>}
        <Ic.chevD className="dd-chev" />
      </button>
      {open && (
        <div ref={menu} tabIndex={-1} className={`dd-menu ${flip ? "up" : ""} ${s.files}`} onKeyDown={onKey}>
          {all.length > 8 && (
            <input className="input dd-search" aria-label="Search files" placeholder="Search…" value={query} onChange={(e) => setQuery(e.target.value)} />
          )}
          <div id={`${id}-tree`} role="tree" aria-label={ariaLabel} aria-multiselectable="true">
            {!q && extra.map((p) => row(p, p, 0, null, repo?.gone.includes(p) ? "Not in the repository now" : undefined))}
            {nodes.map((n) => row(n.path, found ? n.path : n.name, found ? 0 : n.depth, n))}
          </div>
          {loading && !repo && <DropdownSkeleton />}
          {error && <div className="dd-empty" role="alert" style={{ color: "var(--err-text)" }}>{error}</div>}
          {found?.length === 0 && <div className="dd-empty">No matches</div>}
          {found && found.length > MAX_FOUND && <div className="dd-empty">{found.length - MAX_FOUND} more. Type more to find them.</div>}
          {repo && !error && all.length === 0 && <div className="dd-empty">No source files found</div>}
          {repo?.partial && !q && <div className="dd-empty">{repo.folders.length ? "Too many files to list, so only folders show." : "GitHub sent only part of the files."}</div>}
        </div>
      )}
    </div>
  );
}
