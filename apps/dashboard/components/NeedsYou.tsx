"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { NeedsItem, NeedsSection } from "@/lib/needs-you";
import { groupNeeds, type NeedsCard } from "@/lib/needs-group";
import { dueText } from "@/lib/reply-due";

// Client half of "Needs you" (lib/needs-you.ts). The shell holds the list,
// refreshes it every minute while the tab is visible, and drops what this
// browser put off with "Later". The sidebar counts, the per-page strips and
// the /needs-you page all read from here, so they always agree.

const LATER_KEY = "crumb.needs.later";
const LATER_MS = 7 * 24 * 60 * 60 * 1000; // Later hides an item for a week

type Ctx = {
  items: NeedsItem[];
  count: (section?: NeedsSection) => number;
  // Open requests to answer: the inbox's own number.
  needsReply: number;
  later: (keys: string[]) => void;
  // Takes an answered item off the list now; the next refresh confirms it.
  drop: (key: string) => void;
};
const NeedsCtx = createContext<Ctx>({ items: [], count: () => 0, needsReply: 0, later: () => {}, drop: () => {} });

function readLater(): Record<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(LATER_KEY) ?? "{}") as Record<string, number>;
    const now = Date.now();
    return Object.fromEntries(Object.entries(raw).filter(([, until]) => typeof until === "number" && until > now));
  } catch {
    return {};
  }
}

export function NeedsYouProvider({ initial, initialReply, children }: { initial: NeedsItem[]; initialReply: number; children: ReactNode }) {
  const [needsReply, setNeedsReply] = useState(initialReply);
  useEffect(() => setNeedsReply(initialReply), [initialReply]);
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
      if (typeof data.needsReply === "number") setNeedsReply(data.needsReply);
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

  const putOff = useCallback((keys: string[]) => {
    const until = Date.now() + LATER_MS;
    const next = { ...readLater(), ...Object.fromEntries(keys.map((k) => [k, until])) };
    try { localStorage.setItem(LATER_KEY, JSON.stringify(next)); } catch { /* private mode */ }
    setLater(next);
  }, []);

  const drop = useCallback((key: string) => setAll((a) => a.filter((i) => i.key !== key)), []);

  const value = useMemo<Ctx>(() => {
    const items = all.filter((i) => !later[i.key]);
    return {
      items,
      count: (section) => (section ? items.filter((i) => i.section === section).length : groupNeeds(items).length),
      needsReply,
      later: putOff,
      drop,
    };
  }, [all, needsReply, later, putOff, drop]);

  return <NeedsCtx.Provider value={value}>{children}</NeedsCtx.Provider>;
}

export const useNeedsYou = () => useContext(NeedsCtx);

/** A count bubble for a nav link; nothing at zero. "settings" counts every settings page. */
export function NeedsCount({ of }: { of: "inbox" | "settings" | "connections" | "team" }) {
  const { count, needsReply } = useNeedsYou();
  const n = of === "inbox" ? needsReply : of === "team" ? count("team") : count("settings") + (of === "settings" ? count("team") : 0);
  if (n === 0) return null;
  return (
    <span className={of === "inbox" ? "needs-count strong" : "needs-count"} aria-label={of === "inbox" ? `${n} to answer` : `${n} waiting`}>
      {n > 99 ? "99+" : n}
    </span>
  );
}

// Yes does the one change a reviewer proposal names, No means it never comes back.
function useAnswer(item: NeedsItem) {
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
  return { busy, error, answer };
}

// The row opens the request to look first.
function ProposalRow({ item }: { item: NeedsItem }) {
  const { busy, error, answer } = useAnswer(item);
  return (
    <div className="needs-row proposal row-open">
      <Link href={item.href} className="needs-text row-go">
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

// Another decision on the same request, under its main one. The row opens it.
function MoreRow({ item }: { item: NeedsItem }) {
  const { busy, error, answer } = useAnswer(item);
  const note = error ?? item.note;
  return (
    <div className="needs-also row-open">
      <div className="needs-text">
        <Link href={item.href} className="needs-also-title row-go">{item.title}</Link>
        {note && <span className="needs-sub">{note}</span>}
      </div>
      <div className="needs-acts">
        {item.proposal ? (
          <>
            <button type="button" className="btn ghost sm keep" disabled={busy} onClick={() => answer("no")}>No</button>
            <button type="button" className="btn sm" disabled={busy} onClick={() => answer("yes")}>Yes</button>
          </>
        ) : <Link href={item.href} className="btn sm">{item.action}</Link>}
      </div>
    </div>
  );
}

/** "3d" since a customer started waiting; nothing under an hour. */
function waited(at: string): string | null {
  const h = Math.floor((Date.now() - new Date(at).getTime()) / 3_600_000);
  return h < 1 ? null : h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

function Row({ item, also = [], compact }: { item: NeedsItem; also?: NeedsItem[]; compact?: boolean }) {
  const { later } = useNeedsYou();
  if (item.proposal) return <ProposalRow item={item} />;
  const wait = item.kind === "reply" || item.kind === "line" ? waited(item.at) : null;
  const due = item.due != null ? dueText(item.due, Date.now()) : null;
  return (
    <div className={compact ? "needs-row compact row-open" : "needs-row row-open"}>
      <div className="needs-text">
        <span className="needs-title"><Link href={item.href} className="row-go">{item.title}</Link>{(due || wait) && <span className="needs-wait" suppressHydrationWarning>{due ? <span className={due.late ? "inbox-late" : undefined}>{due.text}</span> : `waiting ${wait}`}</span>}</span>
        <span className="needs-sub">{[item.worth, item.nobody && "nobody's yet", item.sub].filter(Boolean).join(" · ")}</span>
      </div>
      <div className="needs-acts">
        <button type="button" className="btn ghost sm" onClick={() => later([item, ...also].map((i) => i.key))}>Later</button>
        <Link href={item.href} className="btn primary sm">{item.action}</Link>
      </div>
    </div>
  );
}

/** A request with everything it waits on. Later puts the whole card off. */
function Card({ card: { lead, more } }: { card: NeedsCard }) {
  if (more.length === 0) return <Row item={lead} />;
  return (
    <div className="needs-card">
      <Row item={lead} also={more} />
      {more.map((i) => <MoreRow key={i.key} item={i} />)}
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
    <section className="needs-strip" aria-label="Waiting on you">
      <div className="needs-strip-head">
        <h2>Waiting on you · {mine.length}</h2>
        {total > Math.min(mine.length, 3) && <Link href="/needs-you">All {total}</Link>}
      </div>
      {mine.slice(0, 3).map((i) => <Row key={i.key} item={i} compact />)}
    </section>
  );
}

/** What waits on this person, in groups; `limit` is how many of each to show. */
export function NeedsList({ limit }: { limit?: number } = {}) {
  const { items } = useNeedsYou();
  if (items.length === 0) {
    return <div className="needs-empty card-empty">Nothing waits on you right now.</div>;
  }
  // A request sits in one group, by its most pressing action.
  const cards = groupNeeds(items);
  const group = ({ lead: i }: NeedsCard) => i.kind === "reply" || i.kind === "line" ? "answer" : i.kind === "promise" ? "promise" : i.proposal ? "ask" : "check";
  const of = (g: ReturnType<typeof group>) => cards.filter((c) => group(c) === g);
  // Named groups with their own counts. One total over all three would sit
  // beside the inbox's number and look like the same thing.
  const groups = [
    { title: "To answer", list: of("answer") },
    { title: "You promised", list: of("promise") },
    { title: "To check", list: of("check") },
    { title: "Suggestions from Crumb", list: of("ask") },
  ].filter((g) => g.list.length > 0);
  // Home shows the first two of each group.
  const cut = limit ? groups.some((g) => g.list.length > limit) : false;
  return (
    <div className="needs-list">
      {groups.map((g) => {
        return (
          <section key={g.title} className="needs-list" aria-label={g.title}>
            <h2 className="needs-split">{g.title} · {g.list.length}</h2>
            {g.list.slice(0, limit).map((c) => <Card key={c.lead.key} card={c} />)}
          </section>
        );
      })}
      {cut && <Link href="/needs-you" className="needs-more">See all</Link>}
    </div>
  );
}
