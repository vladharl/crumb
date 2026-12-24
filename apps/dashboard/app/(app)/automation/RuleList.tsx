"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Ic, Pill } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { noteDemoChange } from "@/components/demo-context";
import { useFlip } from "@/lib/flip";
import { useCardDrag } from "@/lib/useCardDrag";
import { reorderRules } from "./actions";
import s from "./automation.module.css";

export type RuleRow = { id: string; when: string; to: string; sub: string; n: number; enabled: boolean };

const LANES = ["rules"] as const;
type Lane = (typeof LANES)[number];

/**
 * The rules, top to bottom, and where everything else ends up. Drag a tile to
 * change its place (lib/useCardDrag): by mouse from anywhere on it, by touch
 * from its grip or with a hold, by keyboard with Space and the arrows on the
 * grip. In the demo a tile moves on screen and is not saved.
 */
export function RuleList({ rows, left, counts, canEdit, demo }: { rows: RuleRow[]; left: number; counts: boolean; canEdit: boolean; demo: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const root = useRef<HTMLDivElement>(null);
  const snapshot = useFlip(root);
  const [say, setSay] = useState("");

  const saved = rows.map(r => r.id);
  const savedRef = useRef(saved);
  savedRef.current = saved;
  const [order, setOrder] = useState(saved);
  const saving = useRef(0);
  // A list that changed on the server wins, unless a newer drop is on its way there.
  const key = saved.join();
  useEffect(() => { if (!saving.current) setOrder(savedRef.current); }, [key]);

  const byId = new Map(rows.map(r => [r.id, r]));
  const shown = [
    ...order.map(id => byId.get(id)).filter((r): r is RuleRow => !!r),
    ...rows.filter(r => !order.includes(r.id)),
  ];

  async function drop(id: string, _lane: Lane, index: number) {
    const next = shown.map(r => r.id).filter(x => x !== id);
    next.splice(index, 0, id);
    snapshot();
    setOrder(next);
    if (demo) { noteDemoChange(toast.show); return; }
    saving.current++;
    const r = await reorderRules(next).catch(() => ({ ok: false as const, error: "Couldn't save the new order. Try again." }));
    saving.current--;
    toast.show(r.ok ? { message: "Order saved" } : { message: r.error, tone: "error" });
    if (!r.ok && !saving.current) { snapshot(); setOrder(savedRef.current); }
    // The counts depend on the order: the first rule that fits takes the request.
    router.refresh();
  }

  const { drag, ghost, ghostEl, onPointerDown, onKeyDown } = useCardDrag<Lane>({
    root, lanes: LANES, canDrop: () => true, onDrop: drop, beforeMove: snapshot, say: setSay,
  });

  // A tile lifted by keyboard moves in the page: keep focus on its grip.
  useLayoutEffect(() => {
    if (drag?.mode !== "keys") return;
    const grip = root.current?.querySelector<HTMLElement>(`[data-card="${drag.id}"] [data-grip]`);
    if (grip && document.activeElement !== grip) grip.focus();
  }, [drag]);

  const movable = (canEdit || demo) && shown.length > 1;
  const dragged = drag ? byId.get(drag.id) : undefined;

  const tile = (r: RuleRow, isGhost = false) => (
    <div className={`${s.rule} ${movable ? s.movable : ""} ${r.enabled ? "" : s.ruleOff}`}>
      {movable && (
        <span
          className={s.grip}
          data-grip
          // Not a <button>: the drag leaves a press on a button alone.
          role="button"
          tabIndex={isGhost ? -1 : 0}
          aria-label={`Move: ${r.when}`}
          aria-describedby={isGhost ? undefined : "rule-move-hint"}
          onKeyDown={isGhost ? undefined : (e: KeyboardEvent<HTMLElement>) => onKeyDown(e, r.id, "rules", r.when, () => "the list")}
        >
          <Ic.grip width={16} height={16} aria-hidden="true" />
        </span>
      )}
      <span className={s.ruleWhen}>
        {canEdit ? <Link href={`/automation/rules/${r.id}`} draggable={false} tabIndex={isGhost ? -1 : undefined}>{r.when}</Link> : r.when}
        {!r.enabled && <> <Pill>Off</Pill></>}
      </span>
      <span className={s.trail} aria-hidden="true" />
      <span className={`${s.ruleTo} ${s.to}`}>
        <span className={s.toText}><b>{r.to}</b>{r.sub && <span className="text-xs">{r.sub}</span>}</span>
        {counts && <span className={s.n}>{r.n}</span>}
      </span>
    </div>
  );

  // While a tile is up by pointer, its own node stays in the page, hidden
  // (iOS stops sending touch events to a node that leaves), and a slot shows
  // where it will land. By keyboard the tile itself rides in the slot.
  type Entry = { kind: "card" | "lifted" | "source"; r: RuleRow } | { kind: "slot" };
  const view: Entry[] = shown.filter(r => r.id !== dragged?.id).map(r => ({ kind: "card", r }));
  if (drag && dragged) {
    view.splice(drag.index, 0, drag.mode === "keys" ? { kind: "lifted", r: dragged } : { kind: "slot" });
    if (drag.mode === "pointer") view.push({ kind: "source", r: dragged });
  }

  return (
    <div ref={root} className={s.rules}>
      {shown.length > 0 && (
        <div className={s.lane} data-lane="rules">
          {view.map(e => {
            if (e.kind === "slot") return <div key="__slot" data-slot data-flip="__slot"><div className={`board-slot ${s.slot}`} style={{ height: drag?.height ?? 0 }} /></div>;
            const source = e.kind === "source";
            return (
              <div
                key={e.r.id}
                data-card={source ? undefined : e.r.id}
                data-flip={source ? undefined : e.r.id}
                className={`board-card${movable ? " movable" : ""}${source ? " drag-source" : ""}${e.kind === "lifted" ? " lifted" : ""}`}
                onPointerDown={movable ? ev => onPointerDown(ev, e.r.id, "rules") : undefined}
              >
                {tile(e.r)}
              </div>
            );
          })}
        </div>
      )}
      <div className={`${s.rule} ${s.rest} ${movable ? s.movable : ""}`}>
        {movable && <span />}
        <span className={s.ruleWhen}>{shown.length ? "Everything else" : "Every new request"}</span>
        <span className={s.trail} aria-hidden="true" />
        <span className={`${s.ruleTo} ${s.left}`}>
          <span className={s.toText}>Inbox, nobody yet</span>
          {counts && <span className={s.n}>{left}</span>}
        </span>
      </div>
      {movable && <span id="rule-move-hint" hidden>Press Space to pick it up, then use the arrow keys.</span>}
      <p aria-live="polite" style={HIDDEN}>{say}</p>
      {ghost && dragged && createPortal(
        <div ref={ghostEl} className="drag-ghost" style={{ left: ghost.left, top: ghost.top, width: ghost.width }} aria-hidden="true">
          {tile(dragged, true)}
        </div>,
        document.body,
      )}
    </div>
  );
}

const HIDDEN: CSSProperties = { position: "absolute", width: 1, height: 1, margin: 0, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap" };
