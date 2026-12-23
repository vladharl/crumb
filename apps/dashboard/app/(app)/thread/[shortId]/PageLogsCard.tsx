"use client";

import { useState } from "react";
import { Card, CardHead, Dropdown } from "@crumb/ui";
import type { PageLog } from "@crumb/db";
import { isLogError } from "@/lib/page-log-kind";

// What the customer's page logged before they wrote in (lib/page-logs):
// console, network and errors, oldest first, timed back from the send.

const SHOW = [
  { value: "all", label: "All", has: () => true },
  { value: "errors", label: "Errors", has: isLogError },
  { value: "console", label: "Console", has: (l: PageLog) => l.kind !== "network" },
  { value: "network", label: "Network", has: (l: PageLog) => l.kind === "network" },
];

function before(t: string, sentAt: string): string {
  const s = Math.max(0, Math.round((Date.parse(sentAt) - Date.parse(t)) / 1000));
  return s < 3600 ? `-${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : `-${Math.floor(s / 3600)}h`;
}

function tail(l: PageLog): string {
  return [
    l.kind === "network" && l.status !== undefined && (l.status === 0 ? "failed" : String(l.status)),
    l.ms !== undefined && (l.ms < 1000 ? `${l.ms} ms` : `${(l.ms / 1000).toFixed(1)} s`),
    l.n && `×${l.n}`,
  ].filter(Boolean).join(" · ");
}

export function PageLogsCard({ lines, sentAt }: { lines: PageLog[]; sentAt: string }) {
  const [show, setShow] = useState("all");
  const shown = lines.filter(SHOW.find(s => s.value === show)!.has);
  return (
    <Card>
      <CardHead
        title="Logs"
        after={
          <Dropdown
            size="sm"
            ariaLabel="Show logs"
            value={show}
            onChange={setShow}
            buttonStyle={{ width: "auto", minWidth: 130 }}
            className="dd-inline"
            options={SHOW.map(s => ({ value: s.value, label: `${s.label} · ${lines.filter(s.has).length}` }))}
          />
        }
      />
      <div className="card-body">
        {shown.length ? (
          <ul className="page-logs mono" tabIndex={0} aria-label="Page logs">
            {shown.map((l, i) => (
              <li key={i} data-tone={isLogError(l) ? "error" : l.level === "warn" ? "warn" : undefined}>
                <time dateTime={l.t} title={l.t}>{before(l.t, sentAt)}</time>
                <span>{l.msg}{tail(l) && <small> {tail(l)}</small>}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm muted" style={{ margin: 0 }}>None on the page.</p>
        )}
      </div>
    </Card>
  );
}
