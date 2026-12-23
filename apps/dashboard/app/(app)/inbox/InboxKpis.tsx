"use client";

import { Roll } from "@/components/Roll";
import { waitingDays, waitingSince } from "@/lib/loop";
import { Info } from "../insights/charts";
import { inTab } from "./view-query";
import type { InboxRow } from "./InboxTable";

// What waits for this person, in one row of tiles. "Needs your reply" is also
// the number beside Inbox in the menu and on Home. "With no owner" and
// "Longest wait" are about those same requests.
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
  const oldest = Math.floor(waiting.reduce((n, r) => Math.max(n, waitingDays(waitingSince(r), nowMs)), 0));

  return (
    <div className="inbox-kpis">
      <button type="button" className="kpi-tile tint-peach" onClick={() => onShow("any")}>
        <span className="kpi-label">Needs your reply</span>
        <span className="kpi-num"><Roll value={waiting.length} /></span>
      </button>
      <button type="button" className="kpi-tile tint-blue" onClick={() => onShow("none")}>
        <span className="kpi-label">With no owner</span>
        <span className="kpi-num"><Roll value={unowned} /></span>
      </button>
      <div className="kpi-tile tint-butter">
        <span className="kpi-label">Longest wait</span>
        <span className="kpi-num">{oldest}<small>d</small></span>
      </div>
      {unknown > 0 && (
        <div className="kpi-tile tint-mint kpi-open">
          <button type="button" id="unknown" className="kpi-hit" aria-expanded={unknownOpen} onClick={onUnknown}>
            <span className="kpi-label">Not a request yet</span>
            <span className="kpi-num"><Roll value={unknown} /></span>
          </button>
          <span className="kpi-info"><Info label="What not a request yet means">Messages Crumb could not file by itself. They are not in Needs your reply. Check the customer and create the request, and they join the list below.</Info></span>
        </div>
      )}
    </div>
  );
}
