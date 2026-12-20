import { describe, expect, it } from "vitest";
import { progressLabel, rollup, type TicketRow } from "@/lib/item-tickets-rollup";

// How many tickets on one item roll up into the item's one external status.

const row = (key: string, status: string | null, age: number, extra: Partial<TicketRow> = {}): TicketRow => ({
  provider: "linear", ticketKey: key, ticketUid: `uid-${key}`, url: `https://linear.app/a/issue/${key}`,
  status, statusCategory: null, syncedAt: null, createdAt: new Date(2026, 0, age), ...extra,
});

describe("ticket rollup", () => {
  it("is empty with no tickets", () => {
    expect(rollup([]).externalProvider).toBeNull();
  });

  it("shows the oldest ticket that isn't done", () => {
    const r = rollup([row("ENG-3", "Todo", 3), row("ENG-1", "Done", 1), row("ENG-2", "In Progress", 2)]);
    expect(r.externalTicketId).toBe("ENG-2");
    expect(r.externalStatus).toBe("In Progress");
  });

  it("is done only when every ticket is, showing the last to finish", () => {
    const r = rollup([
      row("ENG-1", "Done", 1, { syncedAt: new Date(2026, 1, 5) }),
      row("ENG-2", "Closed", 2, { syncedAt: new Date(2026, 1, 9) }),
    ]);
    expect(r.externalTicketId).toBe("ENG-2");
    expect(r.externalSyncedAt).toEqual(new Date(2026, 1, 9));
  });

  it("trusts the tracker's category over the status name", () => {
    // A team that renamed its done state: "Shipped to prod" in the done category.
    const r = rollup([row("ENG-1", "Shipped to prod", 1, { statusCategory: "done" }), row("ENG-2", "Done", 2, { statusCategory: "doing" })]);
    expect(r.externalTicketId).toBe("ENG-2");
  });

  it("labels progress only with more than one ticket", () => {
    expect(progressLabel([row("A-1", "Done", 1)])).toBeNull();
    expect(progressLabel([row("A-1", "Done", 1), row("A-2", "Todo", 2)])).toBe("1 of 2 done");
  });
});
