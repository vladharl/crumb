/**
 * How an item's many tracker tickets roll up into the one status the inbox,
 * loop and notify code read (items.external_*). Pure: no db imports, so the
 * rule is unit-tested on its own.
 *
 * The item shows its least-finished ticket: the oldest link that isn't done.
 * Once every ticket is done it shows the one that finished last, and its
 * synced_at stands for "when engineering finished" (engDoneUntold).
 */

import { ticketDone } from "./loop";

export type TicketRow = {
  provider: string;
  ticketKey: string;
  ticketUid: string | null;
  url: string | null;
  status: string | null;
  statusCategory: string | null;
  syncedAt: Date | null;
  createdAt: Date;
};

export type Rollup = {
  externalProvider: string | null;
  externalTicketId: string | null;
  externalTicketUid: string | null;
  externalTicketUrl: string | null;
  externalStatus: string | null;
  externalSyncedAt: Date | null;
};

export const EMPTY_ROLLUP: Rollup = {
  externalProvider: null,
  externalTicketId: null,
  externalTicketUid: null,
  externalTicketUrl: null,
  externalStatus: null,
  externalSyncedAt: null,
};

/** Done by the tracker's own category when it sent one, else by the status name. */
export function rowDone(r: Pick<TicketRow, "provider" | "status" | "statusCategory">): boolean {
  if (r.statusCategory) return r.statusCategory === "done";
  return ticketDone(r.provider, r.status);
}

export function rollup(rows: TicketRow[]): Rollup {
  if (rows.length === 0) return EMPTY_ROLLUP;
  const byAge = [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const open = byAge.find(r => !rowDone(r));
  const pick = open ?? byAge.reduce((last, r) =>
    (r.syncedAt?.getTime() ?? 0) >= (last.syncedAt?.getTime() ?? 0) ? r : last);
  return {
    externalProvider: pick.provider,
    externalTicketId: pick.ticketKey,
    externalTicketUid: pick.ticketUid,
    externalTicketUrl: pick.url,
    externalStatus: pick.status,
    externalSyncedAt: pick.syncedAt,
  };
}

/** "2 of 3 done" for the Engineering tile; null with one ticket. */
export function progressLabel(rows: Array<Pick<TicketRow, "provider" | "status" | "statusCategory">>): string | null {
  if (rows.length < 2) return null;
  return `${rows.filter(rowDone).length} of ${rows.length} done`;
}
