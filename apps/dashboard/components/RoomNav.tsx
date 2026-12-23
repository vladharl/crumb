"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

export type RoomPage = { href: string; label: string; external?: boolean; match?: (p: string, q: URLSearchParams) => boolean };

/**
 * A room's own pages, above the page. The Roadmap's and Automation's few pages are tabs; the
 * Reports list is long, so it is one dropdown: the plain questions first,
 * then "More reports".
 */
export function RoomNav({ room, pages, questions = 6 }: { room: string; pages: RoomPage[]; questions?: number }) {
  const path = usePathname();
  const q = useSearchParams();
  const params = new URLSearchParams(q?.toString() ?? "");
  const current = pages.find(p => !p.external && (p.match ? p.match(path, params) : path === p.href));
  const ref = useRef<HTMLDetailsElement>(null);
  // Close the dropdown after a pick or a click elsewhere.
  useEffect(() => { if (ref.current) ref.current.open = false; }, [path, q]);
  useEffect(() => {
    const away = (e: MouseEvent) => { if (ref.current?.open && !ref.current.contains(e.target as Node)) ref.current.open = false; };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !ref.current?.open) return;
      ref.current.open = false;
      ref.current.querySelector("summary")?.focus();
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, []);

  if (room === "reports") {
    const item = (p: RoomPage) => (
      <Link key={p.href} href={p.href} className="room-menu-item" aria-current={p === current ? "page" : undefined}>{p.label}</Link>
    );
    return (
      <div className="room-nav">
        <details className="room-pick" ref={ref}>
          <summary className="dd-trigger">Report: <b>{current?.label ?? "Overview"}</b><span aria-hidden className="room-chev">▾</span></summary>
          <div className="room-menu" role="group" aria-label="Reports">
            {pages.slice(0, questions).map(item)}
            <span className="room-menu-head">More reports</span>
            {pages.slice(questions).map(item)}
          </div>
        </details>
      </div>
    );
  }

  return (
    <div className="room-nav">
      <nav className="seg" aria-label={room[0]!.toUpperCase() + room.slice(1)}>
        {pages.map(p => p.external ? (
          <a key={p.href} href={p.href} target="_blank" rel="noopener noreferrer" aria-label={`${p.label} (opens in a new tab)`}>{p.label} ↗</a>
        ) : (
          <Link key={p.href} href={p.href} aria-current={p === current ? "page" : undefined}>{p.label}</Link>
        ))}
      </nav>
    </div>
  );
}
