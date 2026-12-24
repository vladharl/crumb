"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useIsDemo, noteDemoChange } from "@/components/demo-context";
import { useToast } from "@/components/toast";
import { errorMessage } from "@/lib/action-error";
import { createView, deleteView, shareView, updateView } from "@/lib/views/actions";
import { PATH, readUrl, writeUrl, type Audience, type Canon, type Page, type SavedView } from "@/lib/views/url";

type Refused = { ok: false; error: string };

/**
 * The page's saved views and what the URL shows. Back undoes a change, a
 * refresh keeps your place, and a link opens the same rows. In the demo
 * everything here works on screen and nothing is saved. `onJump` hears the
 * params when another view, Undo, Back or Forward puts them there.
 */
export function useViews(page: Page, views: readonly SavedView[], canon: Canon, onJump?: (params: URLSearchParams) => void) {
  const demo = useIsDemo();
  const toast = useToast();
  const search = useSearchParams();
  // What was just saved shows at once; the server's list takes over when it lands.
  const [local, setLocal] = useState<ReadonlyMap<string, SavedView | null>>(new Map());
  useEffect(() => { if (!demo) setLocal(new Map()); }, [views, demo]);
  const all = useMemo(() => {
    const out = views.flatMap(v => (local.has(v.id) ? local.get(v.id) ?? [] : [v]));
    for (const [id, v] of local) if (v && !views.some(x => x.id === id)) out.push(v);
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }, [views, local]);
  const allRef = useRef(all);
  allRef.current = all;
  const put = (id: string, v: SavedView | null) => {
    const next = new Map(local).set(id, v);
    allRef.current = [...allRef.current.filter(x => x.id !== id), ...(v ? [v] : [])];
    setLocal(next);
  };

  const { view, missing, params } = useMemo(() => readUrl(search, all), [search, all]);
  const query = canon(params);
  const changed = query !== (view ? canon(view.query) : "");

  const go = useCallback((qs: string, replace = false) => {
    if (qs === window.location.search.slice(1)) return;
    window.history[replace ? "replaceState" : "pushState"](null, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
  }, []);
  const jump = useRef(onJump);
  jump.current = onJump;
  const jumped = () => jump.current?.(readUrl(window.location.search, allRef.current).params);
  useEffect(() => {
    window.addEventListener("popstate", jumped);
    return () => window.removeEventListener("popstate", jumped);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  /** Changes the page's params. It reads the live URL, since Next applies a push a frame later and a quick second change must not land on a stale first one. */
  const update = useCallback((fn: (p: URLSearchParams) => URLSearchParams, replace = false) => {
    const live = readUrl(window.location.search, allRef.current);
    go(writeUrl(fn(live.params), live.view, canon), replace);
  }, [canon, go]);

  const [pending, setPending] = useState(false);
  /** One write: the demo skips it, a failure says so. */
  async function save<R extends { ok: true }>(act: () => Promise<R | Refused>, inDemo: R): Promise<R | null> {
    if (demo) { noteDemoChange(toast.show); return inDemo; }
    setPending(true);
    const r = await act().catch((): Refused => ({ ok: false, error: "" }));
    setPending(false);
    if (r.ok) return r;
    toast.show({ message: errorMessage(r.error), tone: "error" });
    return null;
  }

  // The demo has said that nothing is saved.
  const done = (message: string) => { if (!demo) toast.show({ message }); };

  return {
    all, view, missing, params, query, changed, pending, update,
    /** Opens a saved view, or the page's own with `qs`. */
    open: (v: SavedView | null, qs = "") => { go(v ? `view=${v.id}` : qs); jumped(); },
    undo: () => { go(view ? `view=${view.id}` : ""); jumped(); },
    link: (v: SavedView) => `${window.location.origin}${PATH[page]}?view=${v.id}`,
    async create(name: string, audience: Audience, people: string[]): Promise<boolean> {
      const r = await save(() => createView(page, name, query, audience, people),
        { ok: true, view: { id: crypto.randomUUID(), name, query, audience, people, mine: true } });
      if (!r) return false;
      put(r.view.id, r.view);
      go(`view=${r.view.id}`, true);
      done(`Saved “${r.view.name}”.`);
      return true;
    },
    async saveChanges(): Promise<void> {
      if (!view) return;
      const r = await save(() => updateView(view.id, query), { ok: true, query });
      if (!r) return;
      put(view.id, { ...view, query: r.query });
      go(`view=${view.id}`, true);
      done(view.audience === "everyone" ? `Updated “${view.name}” for everyone.` : `Updated “${view.name}”.`);
    },
    async share(audience: Audience, people: string[]): Promise<void> {
      if (!view) return;
      const was = view;
      put(view.id, { ...view, audience, people });
      if (!(await save(() => shareView(view.id, audience, people), { ok: true, people }))) put(view.id, was);
    },
    async remove(): Promise<void> {
      if (!view) return;
      if (!(await save(() => deleteView(view.id), { ok: true }))) return;
      put(view.id, null);
      go("", true);
      jumped();
      done(`Deleted “${view.name}”.`);
    },
  };
}
export type Views = ReturnType<typeof useViews>;
