"use client";

import { Roll } from "@/components/Roll";
import { Info } from "../insights/charts";
import { inTab } from "./view-query";
import type { InboxRow } from "./InboxTable";
import { rowDueMs } from "./view-query";

// What waits, in one row of tiles. "To answer" is also the number beside Inbox
// in the menu and on Home. "Nobody's yet" and "Late" are parts of it.
export function InboxKpis({ rows, meId, nowMs, unknown, unknownOpen, onUnknown, onShow }: {
  rows: InboxRow[];
  meId: string;
  nowMs: number;
  unknown: number;
  unknownOpen: boolean;
  onUnknown: () => void;
  onShow: (owner: "any" | "none") => void;
}) {
  const waiting = rows.filter(r => inTab(r, "yours", meId));
  const unowned = waiting.filter(r => !r.assigneeId).length;
  const late = waiting.filter(r => (rowDueMs(r) ?? Infinity) <= nowMs).length;

  return (
    <div className="inbox-kpis">
      <button type="button" className="kpi-tile tint-peach" onClick={() => onShow("any")}>
        <span className="kpi-label">To answer</span>
        <span className="kpi-num"><Roll value={waiting.length} /></span>
      </button>
      <button type="button" className="kpi-tile tint-blue" onClick={() => onShow("none")}>
        <span className="kpi-label">Nobody&apos;s yet</span>
        <span className="kpi-num"><Roll value={unowned} /></span>
      </button>
      <div className="kpi-tile tint-butter kpi-late">
        <span className="kpi-label">Late</span>
        <span className="kpi-num"><Roll value={late} /></span>
        <span className="kpi-info"><Info label="What late means">Past the time in Automation, Reply times, counted from the customer&apos;s last message.</Info></span>
      </div>
      {unknown > 0 && (
        <div className="kpi-tile tint-mint kpi-open">
          <button type="button" id="unknown" className="kpi-hit" aria-expanded={unknownOpen} onClick={onUnknown}>
            <span className="kpi-label">Not a request yet</span>
            <span className="kpi-num"><Roll value={unknown} /></span>
          </button>
          <span className="kpi-info"><Info label="What not a request yet means">Messages Crumb could not file by itself. They are not in To answer. Check the customer and create the request, and they join the list below.</Info></span>
        </div>
      )}
    </div>
  );
}
