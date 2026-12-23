"use client";

import { useEffect, useRef, useState } from "react";
import type { NetHeader } from "@/lib/replay/net";

// The page's network requests beside the replay. Each lights up while the
// replay is at it; opening one jumps there and shows what was sent and what
// came back (what the recorder keeps: apps/widget/src/net.ts).

export type NetEvent = {
  /** Sent, in ms from the start of the replay. */
  t: number;
  method: string;
  url: string;
  status: number;
  durationMs: number;
  reqHeaders?: NetHeader[];
  respHeaders?: NetHeader[];
  reqBody?: string;
  respBody?: string;
  error?: string;
};

type Recorded = { timestamp: number; type?: number; data?: { tag?: string; payload?: Omit<NetEvent, "t"> & { at?: number } } };

/** Requests in the order they were sent. The event lands when a request ends. */
export function netEventsOf(events: Array<{ timestamp: number }>, base: number): NetEvent[] {
  return (events as Recorded[])
    .flatMap(e => {
      const p = e.type === 5 && e.data?.tag === "network" ? e.data.payload : undefined;
      return p ? [{ ...p, t: Math.max(0, (p.at ?? e.timestamp - p.durationMs) - base) }] : [];
    })
    .sort((a, b) => a.t - b.t);
}

/** Lit from sent to answered, and for at least a second of watching. */
export function isLit(n: Pick<NetEvent, "t" | "durationMs">, currentMs: number, speed: number): boolean {
  return currentMs >= n.t && currentMs < n.t + Math.max(n.durationMs, 1000 * speed);
}

// Text-safe tones: the status code is 10px text, so each clears 4.5:1.
export function statusColor(s: number): string {
  if (s === 0 || s >= 500) return "var(--rust-deep)";
  if (s >= 400) return "var(--amber-deep)";
  if (s >= 300) return "var(--mute)";
  return "var(--green-deep)";
}

const clock = (ms: number): string => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

// Just the path + query, so the list stays readable.
function shortUrl(u: string): string {
  try { const x = new URL(u); return (x.pathname + x.search) || x.href; } catch { return u; }
}

function pretty(body: string): string {
  try { return JSON.stringify(JSON.parse(body), null, 2); } catch { return body; }
}

export function ReplayNetwork({ events, currentMs, speed, onSeek }: { events: NetEvent[]; currentMs: number; speed: number; onSeek: (ms: number) => void }) {
  const [open, setOpen] = useState<number | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const latest = events.reduce((at, n, i) => (isLit(n, currentMs, speed) ? i : at), -1);

  // Keep the lit request in view, unless someone is reading an open one.
  useEffect(() => {
    const box = list.current;
    const row = box?.children[latest] as HTMLElement | undefined;
    if (!box || !row || open !== null) return;
    const top = row.offsetTop - box.offsetTop;
    if (top < box.scrollTop) box.scrollTop = top;
    else if (top + row.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = top + row.offsetHeight - box.clientHeight;
  }, [latest, open]);

  return (
    <section className="replay-net" aria-label="Network">
      <div className="row gap-2 center" style={{ padding: "8px 12px", borderBottom: "var(--border)" }}>
        <span className="text-xs" style={{ fontWeight: 600 }}>Network</span>
        <span className="text-2xs muted">{events.length} request{events.length === 1 ? "" : "s"}</span>
      </div>
      <ul ref={list}>
        {events.map((n, i) => (
          <li key={i} data-lit={isLit(n, currentMs, speed) || undefined}>
            <button type="button" className="mono" aria-expanded={open === i} title={n.url} onClick={() => { setOpen(open === i ? null : i); if (open !== i) onSeek(n.t); }}>
              <time>{clock(n.t)}</time>
              <b style={{ color: statusColor(n.status) }}>{n.status || "ERR"}</b>
              <span>{n.method}</span>
              <span className="truncate">{shortUrl(n.url)}</span>
              <span>{Math.round(n.durationMs)}ms</span>
            </button>
            {open === i && <Details n={n} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Details({ n }: { n: NetEvent }) {
  const bare = !n.reqHeaders && !n.respHeaders && !n.reqBody && !n.respBody;
  return (
    <div className="replay-net-more">
      <Part label="Address"><pre>{n.url}</pre></Part>
      {n.error && <Part label="Error"><pre style={{ color: "var(--err-text)" }}>{n.error}</pre></Part>}
      {n.reqBody && <Part label="Payload"><pre tabIndex={0}>{pretty(n.reqBody)}</pre></Part>}
      {n.respBody && <Part label="Response"><pre tabIndex={0}>{pretty(n.respBody)}</pre></Part>}
      {n.reqHeaders && <Part label="Request headers"><Headers list={n.reqHeaders} /></Part>}
      {n.respHeaders && <Part label="Response headers"><Headers list={n.respHeaders} /></Part>}
      {bare && !n.error && <span className="text-2xs muted">Headers and contents weren&apos;t recorded.</span>}
    </div>
  );
}

function Part({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><h4>{label}</h4>{children}</div>;
}

function Headers({ list }: { list: NetHeader[] }) {
  return <pre tabIndex={0}>{list.map(([k, v]) => `${k}: ${v}`).join("\n")}</pre>;
}
