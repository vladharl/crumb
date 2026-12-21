"use client";

import { useState } from "react";
import { Btn } from "@crumb/ui";
import { Dialog } from "@/components/Dialog";
import type { BoardCol } from "./InitiativesBoard";

const COLUMN_LABEL: Record<BoardCol, string> = { now: "Now", next: "Next", later: "Later" };

// Per browser, like Needs you's Later: a person who ticks "Don't remind me
// again" moves public cards without this popup from then on.
const SKIP_KEY = "crumb_skip_move_email_confirm";

export function skipEmailConfirm(): boolean {
  try { return localStorage.getItem(SKIP_KEY) === "1"; } catch { return false; }
}

function rememberSkip() {
  try { localStorage.setItem(SKIP_KEY, "1"); } catch { /* private mode */ }
}

/**
 * Asks before a move that emails a public roadmap item's followers. Move
 * goes on to the usual Undo toast; Cancel puts the card back.
 */
export function EmailMoveConfirm({ name, followers, target, onMove, onCancel }: {
  name: string;
  followers: number;
  target: BoardCol;
  onMove: () => void;
  onCancel: () => void;
}) {
  const [dontAsk, setDontAsk] = useState(false);
  const people = `${followers} ${followers === 1 ? "follower" : "followers"}`;
  return (
    <Dialog labelledBy="email-move-title" onClose={onCancel} className="sheet" style={{ padding: 20, width: "min(440px, 100%)" }}>
      <div className="col gap-3">
        <h3 id="email-move-title" className="serif text-lg" style={{ margin: 0 }}>Email {people}?</h3>
        <p className="text-sm" style={{ margin: 0 }}>
          Moving <strong style={{ fontWeight: 600 }}>{name}</strong> to {COLUMN_LABEL[target]} emails its {people}.
        </p>
        <label className="row gap-2 center text-sm">
          <input type="checkbox" checked={dontAsk} onChange={e => setDontAsk(e.target.checked)} />
          Don&apos;t remind me again
        </label>
        <div className="row gap-2" style={{ justifyContent: "flex-end" }}>
          <Btn sm onClick={onCancel}>Cancel</Btn>
          <Btn sm variant="primary" autoFocus onClick={() => { if (dontAsk) rememberSkip(); onMove(); }}>
            Move and email
          </Btn>
        </div>
      </div>
    </Dialog>
  );
}
