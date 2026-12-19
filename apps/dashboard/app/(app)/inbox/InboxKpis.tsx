"use client";

import { Roll } from "@/components/Roll";
import { loopTurn, waitingDays, waitingSince } from "@/lib/loop";
import type { InboxRow } from "./InboxTable";

// Bento summary tiles over the same scoped rows the tabs count, so a tile and
// its tab always agree. Clicking a tile opens that tab.
export function InboxKpis({ rows, nowMs, onTab }: {
  rows: InboxRow[];
  nowMs: number;
  onTab: (tab: "yours" | "closed") => void;
}) {
  const yours = rows.filter(r => loopTurn(r) === "yours");
  const accounts = new Set(yours.map(r => r.accountId)).size;
  const oldest = Math.floor(yours.reduce((n, r) => Math.max(n, waitingDays(waitingSince(r), nowMs)), 0));
  const closed = rows.filter(r => loopTurn(r) === "closed").length;

  return (
    <div className="inbox-kpis">
      <button type="button" className="kpi-tile tint-peach" onClick={() => onTab("yours")}>
        <span className="kpi-label">Your turn</span>
        <span className="kpi-num"><Roll value={yours.length} /></span>
        <span className="kpi-sub">loops waiting on a reply</span>
      </button>
      <div className="kpi-tile tint-blue">
        <span className="kpi-label">Accounts waiting</span>
        <span className="kpi-num"><Roll value={accounts} /></span>
        <span className="kpi-sub">customers on your turn</span>
      </div>
      <div className="kpi-tile tint-butter">
        <span className="kpi-label">Longest wait</span>
        <span className="kpi-num">{oldest}<small>d</small></span>
        <span className="kpi-sub">{yours.length ? "oldest loop on your turn" : "nothing waiting"}</span>
      </div>
      <button type="button" className="kpi-tile tint-mint" onClick={() => onTab("closed")}>
        <span className="kpi-label">Closed</span>
        <span className="kpi-num"><Roll value={closed} /></span>
        <span className="kpi-sub">loops with an outcome</span>
      </button>
    </div>
  );
}
