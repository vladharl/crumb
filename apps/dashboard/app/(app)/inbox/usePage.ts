"use client";

import { useEffect, useState } from "react";
import type { InboxPage, PickedRow } from "./view";

async function get<T>(qs: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`/inbox/rows?${qs}`, { signal });
  // Signed out: the redirect lands on a page, not on rows.
  if (!res.ok || !res.headers.get("content-type")?.includes("json")) throw new Error(`rows ${res.status}`);
  return res.json() as Promise<T>;
}

/**
 * The rows on screen. A small inbox has all of them from the start. A big one
 * asks the server for the first `take` rows of each view, and keeps showing the
 * last ones until those land.
 */
export function usePage(first: InboxPage, key: string, take: number, onError: () => void): { page: InboxPage; loading: boolean } {
  const [page, setPage] = useState(first);
  // Fresh rows from the server. Longer lists than they hold are asked for again.
  const [seen, setSeen] = useState(first);
  const [stale, setStale] = useState(false);
  const fits = (p: InboxPage) => p.all || (p.key === key && p.take >= take);
  if (first !== seen) {
    setSeen(first);
    if (fits(first)) { setPage(first); setStale(false); }
    else setStale(true);
  }

  const loading = !fits(page);
  const [failed, setFailed] = useState<string | null>(null);
  const want = `${key}&take=${take}`;
  const ask = (loading && failed !== want) || stale;
  const typing = !page.all && new URLSearchParams(page.key).get("q") !== new URLSearchParams(key).get("q");
  useEffect(() => {
    if (!ask) return;
    const ac = new AbortController();
    const t = window.setTimeout(() => {
      get<InboxPage>(want, ac.signal).then(
        p => { setPage(p); setStale(false); setFailed(null); },
        () => {
          if (ac.signal.aborted) return;
          setStale(false);
          setFailed(want);
          onError();
        },
      );
    }, typing ? 200 : 0);
    return () => { window.clearTimeout(t); ac.abort(); };
  }, [ask, want, seen]); // eslint-disable-line react-hooks/exhaustive-deps

  return { page, loading };
}

/** Every row of a view, with what a bulk action needs of it. */
export const loadPicked = (key: string) => get<PickedRow[]>(`${key}&pick=1`);
