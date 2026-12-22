"use client";

import {
  createContext, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode,
} from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

// Nobody should have to reload a page. This holds the shared pieces:
//   useLeaveGone    a page whose subject was just deleted goes back to the page
//                   the visitor came from, and links to it hide at once
//   FreshPages      a page reached with Back, or a tab that was away for a
//                   while, shows what the server has now
//   useAutoRefresh  a page waiting on work elsewhere follows it by itself

// ── Where the visitor came from ──────────────────────────────
// The app pages behind this one, oldest first, as full hrefs. The browser
// won't say what its history holds, so this keeps only what it saw happen: a
// first page has nothing behind it, and leaving falls back to a named page.
const trail: string[] = [];
const pathOf = (href: string) => href.split("?")[0]!;

/** Pure half of the trail, for tests: `popped` when Back or Forward led here. */
export function walk(list: string[], href: string, popped: boolean): string[] {
  if (list[list.length - 1] === href) return list;
  if (!popped) return [...list, href];
  const at = list.lastIndexOf(href);
  return at >= 0 ? list.slice(0, at + 1) : [href];
}

/** How to leave the page at the end of the trail, skipping pages that are gone. */
export function wayBack(list: string[], here: string, gone: ReadonlySet<string>, fallback: string): "back" | string {
  let i = list.length - 1;
  while (i >= 0 && (pathOf(list[i]!) === here || gone.has(pathOf(list[i]!)))) i--;
  if (i < 0) return fallback;
  // Right behind this page: Back keeps its scroll position and filters.
  return i === list.length - 2 ? "back" : list[i]!;
}

// ── What's gone ──────────────────────────────────────────────
type Gone = { gone: ReadonlySet<string>; hide: (hrefs: string[]) => void; show: (hrefs: string[]) => void };
const GoneCtx = createContext<Gone>({ gone: new Set(), hide: () => {}, show: () => {} });

/** The hrefs of deleted things, from the moment of the delete (Undo may still be open). */
export const useGone = () => useContext(GoneCtx);

// Every link to a deleted thing hides on the same frame, on whatever page the
// visitor lands on, until the refreshed page no longer has it. A row that holds
// more than its link carries data-gone={href}, so the whole row goes.
function goneCss(gone: ReadonlySet<string>): string {
  const safe = [...gone].filter(h => /^[\w/-]+$/.test(h));
  if (safe.length === 0) return "";
  return `${safe.map(h => `main [data-gone="${h}"],main a[href="${h}"]`).join(",")}{display:none!important}`;
}

// Back after this long away, a tab re-reads its page.
const AWAY_MS = 30_000;

// Not while someone is typing or answering a dialog.
function busy(): boolean {
  const el = document.activeElement;
  return !!document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]')
    || (el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)));
}

function Tracker() {
  const router = useRouter();
  const pathname = usePathname();
  const query = useSearchParams().toString();
  const href = query ? `${pathname}?${query}` : pathname;
  // Back or Forward can be heard before or after the page it leads to renders
  // (Next renders inside its own popstate listener), so each half leaves the
  // other a note: where the step went, or the page that just rendered.
  const poppedTo = useRef<string | null>(null);
  const rendered = useRef<{ href: string; before: string[] } | null>(null);

  const step = useCallback((to: string, before: string[], popped: boolean) => {
    const samePage = before.length > 0 && pathOf(before[before.length - 1]!) === pathOf(to);
    trail.splice(0, trail.length, ...walk(before, to, popped));
    // Back shows the page as it was when it was left: read it again. A step
    // between two views of one page (the inbox filters) has nothing to re-read.
    if (popped && !samePage) router.refresh();
  }, [router]);

  useEffect(() => {
    const onPop = () => {
      const r = rendered.current;
      rendered.current = null;
      if (r && pathOf(r.href) === window.location.pathname) step(r.href, r.before, true);
      else poppedTo.current = window.location.pathname;
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [step]);
  // Outside the app shell nothing is tracked, so the trail can't be trusted after it.
  useEffect(() => () => { trail.length = 0; }, []);

  useEffect(() => {
    const popped = poppedTo.current === pathname;
    poppedTo.current = null;
    const before = [...trail];
    step(href, before, popped);
    if (popped) return;
    // Only a popstate already being handled can still claim this page.
    const note = rendered.current = { href, before };
    setTimeout(() => { if (rendered.current === note) rendered.current = null; }, 0);
  }, [href, pathname, step]);

  useEffect(() => {
    let left = document.hidden ? Date.now() : 0;
    const onChange = () => {
      if (document.hidden) { left = Date.now(); return; }
      // The inbox re-reads itself on every return (InboxTable).
      if (left && Date.now() - left > AWAY_MS && window.location.pathname !== "/inbox" && !busy()) router.refresh();
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, [router]);

  return null;
}

export function FreshPages({ children }: { children: ReactNode }) {
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const hide = useCallback((hrefs: string[]) => setGone(prev => new Set([...prev, ...hrefs])), []);
  const show = useCallback((hrefs: string[]) => setGone(prev => new Set([...prev].filter(h => !hrefs.includes(h)))), []);
  const value = useMemo(() => ({ gone, hide, show }), [gone, hide, show]);
  const css = goneCss(gone);
  return (
    <GoneCtx.Provider value={value}>
      <Suspense fallback={null}><Tracker /></Suspense>
      {css && <style>{css}</style>}
      {children}
    </GoneCtx.Provider>
  );
}

/**
 * Leaves the page of something that was just deleted: back to the page the
 * visitor came from, or to `fallback` when they opened it by its link.
 */
export function useLeave(): (fallback: string) => void {
  const router = useRouter();
  const { gone } = useGone();
  const latest = useRef(gone);
  latest.current = gone;
  return useCallback((fallback: string) => {
    const to = wayBack(trail, window.location.pathname, latest.current, fallback);
    if (to === "back") router.back();
    // replace: Back must not lead to a page that no longer exists.
    else router.replace(to);
  }, [router]);
}

/**
 * Deletes the thing this page is about, for a delete with no Undo. Leaves
 * first, so its own page never turns into "not found", then re-reads the page
 * the visitor landed on. `run` reports its own failure and returns false.
 */
export function useLeaveGone(): (fallback: string, run: () => Promise<boolean>) => Promise<void> {
  const router = useRouter();
  const leave = useLeave();
  const { hide, show } = useGone();
  return useCallback(async (fallback, run) => {
    const here = window.location.pathname;
    hide([here]);
    leave(fallback);
    const ok = await run().catch(() => false);
    if (!ok) show([here]);
    router.refresh();
  }, [router, leave, hide, show]);
}

/** Re-reads the page every `everyMs` while `on`, for at most `forMs`, only in a visible tab. */
export function useAutoRefresh(on: boolean, everyMs: number, forMs = Infinity): void {
  const router = useRouter();
  useEffect(() => {
    if (!on) return;
    const end = Date.now() + forMs;
    const id = setInterval(() => {
      if (Date.now() > end) clearInterval(id);
      else if (!document.hidden) router.refresh();
    }, everyMs);
    return () => clearInterval(id);
  }, [on, everyMs, forMs, router]);
}
