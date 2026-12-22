"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { NeedsItem, NeedsSection } from "@/lib/needs-you";

// Client half of "Needs you" (lib/needs-you.ts). The shell holds the list,
// refreshes it every minute while the tab is visible, and drops what this
// browser put off with "Later". The sidebar counts, the per-page strips and
// the /needs-you page all read from here, so they always agree.

const LATER_KEY = "crumb.needs.later";
const LATER_MS = 7 * 24 * 60 * 60 * 1000; // Later hides an item for a week

type Ctx = {
  items: NeedsItem[];
  count: (section?: NeedsSection) => number;
  later: (key: string) => void;
  // Takes an answered item off the list now; the next refresh confirms it.
  drop: (key: string) => void;
};
const NeedsCtx = createContext<Ctx>({ items: [], count: () => 0, later: () => {}, drop: () => {} });

function readLater(): Record<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(LATER_KEY) ?? "{}") as Record<string, number>;
    const now = Date.now();
    return Object.fromEntries(Object.entries(raw).filter(([, until]) => typeof until === "number" && until > now));
  } catch {
    return {};
  }
}

export function NeedsYouProvider({ initial, children }: { initial: NeedsItem[]; children: ReactNode }) {
  const [all, setAll] = useState(initial);
  const [later, setLater] = useState<Record<string, number>>({});
  // A refreshed page brings a fresh list with it.
  useEffect(() => setAll(initial), [initial]);

  useEffect(() => {
    setLater(readLater());
    const onStorage = (e: StorageEvent) => { if (e.key === LATER_KEY) setLater(readLater()); };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // Refresh on every page change (acting on an item usually navigates), and
  // every minute while the tab is visible.
  const pathname = usePathname();
  const refresh = useCallback(async () => {
    if (document.hidden) return;
    try {
      const res = await fetch("/api/v1/needs-you", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.items)) setAll(data.items);
    } catch { /* best-effort */ }
  }, []);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    if (mounted) void refresh();
    else setMounted(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);
  useEffect(() => {
    const id = setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", refresh); };
  }, [refresh]);

  const putOff = useCallback((key: string) => {
    const next = { ...readLater(), [key]: Date.now() + LATER_MS };
    try { localStorage.setItem(LATER_KEY, JSON.stringify(next)); } catch { /* private mode */ }
    setLater(next);
  }, []);

  const drop = useCallback((key: string) => setAll((a) => a.filter((i) => i.key !== key)), []);

  const value = useMemo<Ctx>(() => {
    const items = all.filter((i) => !later[i.key]);
    return {
      items,
      count: (section) => (section ? items.filter((i) => i.section === section).length : items.length),
      later: putOff,
      drop,
    };
  }, [all, later, putOff, drop]);

  return <NeedsCtx.Provider value={value}>{children}</NeedsCtx.Provider>;
}

export const useNeedsYou = () => useContext(NeedsCtx);

/** A count bubble for a nav link; nothing at zero. */
export function NeedsCount({ section, strong = false }: { section?: NeedsSection; strong?: boolean }) {
  const n = useNeedsYou().count(section);
  if (n === 0) return null;
  return (
    <span className={strong ? "needs-count strong" : "needs-count"} aria-label={`${n} need you`}>
      {n > 99 ? "99+" : n}
    </span>
  );
}

// A reviewer proposal: the title opens the request to look first; Yes does
// the one change it names, No means it never comes back.
function ProposalRow({ item, compact }: { item: NeedsItem; compact?: boolean }) {
  const router = useRouter();
  const { drop } = useNeedsYou();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function answer(decision: "yes" | "no") {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/agent/proposals/${item.proposal!.id}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision }),
      });
      // The public demo answers "demo" and saves nothing: the row goes on
      // screen and is back on the next refresh, like every demo gesture.
      const demo = res.status === 403 && (await res.json().catch(() => null))?.error === "demo";
      if (!res.ok && !demo) throw new Error(String(res.status));
      drop(item.key);
      // Yes changed a request: show it on the page around this list too.
      if (!demo) router.refresh();
    } catch {
      setError("That didn’t go through. Try again.");
      setBusy(false);
    }
  }
  return (
    <div className={compact ? "needs-row proposal compact" : "needs-row proposal"}>
      <Link href={item.href} className="needs-text">
        <span className="needs-title">{item.title}</span>
        <span className="needs-sub">{error ?? item.sub}</span>
      </Link>
      <div className="needs-acts">
        <button type="button" className="btn ghost sm keep" disabled={busy} onClick={() => answer("no")}>No</button>
        <button type="button" className="btn primary sm" disabled={busy} onClick={() => answer("yes")}>Yes</button>
      </div>
    </div>
  );
}

function Row({ item, compact }: { item: NeedsItem; compact?: boolean }) {
  const { later } = useNeedsYou();
  if (item.proposal) return <ProposalRow item={item} compact={compact} />;
  return (
    <div className={compact ? "needs-row compact" : "needs-row"}>
      <div className="needs-text">
        <span className="needs-title">{item.title}</span>
        <span className="needs-sub">{item.sub}</span>
      </div>
      <div className="needs-acts">
        <button type="button" className="btn ghost sm" onClick={() => later(item.key)}>Later</button>
        <Link href={item.href} className="btn primary sm">{item.action}</Link>
      </div>
    </div>
  );
}

/** The peach strip at the top of a page: up to three of its items. */
export function NeedsStrip({ section }: { section: NeedsSection }) {
  const { items, count } = useNeedsYou();
  const mine = items.filter((i) => i.section === section);
  if (mine.length === 0) return null;
  const total = count();
  return (
    <section className="needs-strip" aria-label="Needs you">
      <div className="needs-strip-head">
        <h2>Needs you · {mine.length}</h2>
        {total > Math.min(mine.length, 3) && <Link href="/needs-you">All {total}</Link>}
      </div>
      {mine.slice(0, 3).map((i) => <Row key={i.key} item={i} compact />)}
    </section>
  );
}

/** The full list on /needs-you. */
export function NeedsList({ limit }: { limit?: number } = {}) {
  const { items } = useNeedsYou();
  if (items.length === 0) {
    return <div className="needs-empty card-empty">Nothing needs you right now.</div>;
  }
  const shown = limit ? items.slice(0, limit) : items;
  return (
    <div className="needs-list">
      {shown.map((i) => <Row key={i.key} item={i} />)}
      {shown.length < items.length && (
        <Link href="/needs-you" className="needs-more">See all {items.length}</Link>
      )}
    </div>
  );
}
