"use client";

import { useIsDemo, noteDemoChange } from "@/components/demo-context";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition, type CSSProperties } from "react";
import { createPortal, flushSync } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Btn, Card, Ic, SkeletonBlock, Switch } from "@crumb/ui";
import type { Announce } from "@/lib/changelog";
import { AnnouncePrompt } from "@/app/(app)/changelog/Announce";
import { InitiativeStatusPill } from "./InitiativeChip";
import { reorderInitiatives, setInitiativePublic, updateInitiative } from "./actions";
import { MOVE_UNDONE, fullSlot, moveEmailsFollowers, movedMessage, placeInLane } from "./useColumnMove";
import { formatArr } from "@/lib/priority";
import { isMaskedArr } from "@/lib/arr-mask";
import { formatDate } from "@/lib/timefmt";
import { sendAfterDelay, STATUS_EMAIL_DELAY_MS } from "@/components/ReplyComposer";
import { useToast } from "@/components/toast";
import { NO_TARGET, targetText } from "@/lib/roadmap-timeline";
import { useFlip } from "@/lib/flip";
import { useCardDrag } from "@/lib/useCardDrag";
import { active, describe, EMPTY } from "@/lib/views/query";
import { compare, GROUPS, laneOf, lanesBy, passes, readRoadmap, roadmapFields, roadmapQuery, SORTS, writeRoadmap, type As, type GroupBy, type RoadmapLists, type RoadmapView, type Sort } from "@/lib/views/roadmap";
import type { SavedView } from "@/lib/views/url";
import { DisplayMenu } from "@/components/views/DisplayMenu";
import { FilterButton } from "@/components/views/FilterButton";
import { useViews } from "@/components/views/useViews";
import { ViewActions, type Teammate } from "@/components/views/ViewActions";
import { ViewMenu } from "@/components/views/ViewMenu";
import { ViewNotes } from "@/components/views/ViewNotes";
import vcss from "@/components/views/views.module.css";
import { EmailMoveConfirm, skipEmailConfirm } from "./EmailMoveConfirm";
import { RoadmapList } from "./RoadmapList";

export type BoardCol = "now" | "next" | "later";
export type BoardKey = BoardCol | "unscheduled" | "shipped";

export type BoardItem = {
  id: string;
  shortId: string;
  name: string;
  status: string;
  color: string | null;
  column: BoardCol | null;
  order: number;
  isPublic: boolean;
  followers: number;
  // ARR of the distinct accounts whose customers voted (followed) in the widget.
  voteArrCents: number;
  // Revenue at stake: ARR summed over the distinct accounts with OPEN feedback
  // in this initiative (the same unit the inbox ranks on), and that account
  // count. Lets the Now/Next/Later board be read by revenue, not gut feel.
  arrAtStakeCents: number;
  accountCount: number;
  // What the filter reads (lib/views/roadmap RoadmapFacts).
  ownerId: string | null;
  confidence: string | null;
  requestCount: number;
  customerIds: string[];
  areaIds: string[];
  nextRenewalMs: number | null;
  fields: Record<string, string[]>;
  ownerName: string | null;
  createdAt: string; // ISO
  // The day it's aimed at (YYYY-MM-DD), else only its quarter.
  targetDate: string | null;
  targetQuarter: string | null;
  shippedAt: string | null; // ISO, while shipped (lib/roadmap shippedAtSql)
};

const COLUMNS: Array<{ key: BoardKey; label: string; hint: string }> = [
  { key: "unscheduled", label: "Unscheduled", hint: "Not on the public roadmap" },
  { key: "now", label: "Now", hint: "Shipping / in progress" },
  { key: "next", label: "Next", hint: "Up soon" },
  { key: "later", label: "Later", hint: "On the horizon" },
  { key: "shipped", label: "Shipped", hint: "Recently shipped first" },
];

/** The page's own view, above the saved ones. */
const PRESETS = [{ value: "all", label: "All items" }];

const colOf = (key: Exclude<BoardKey, "shipped">): BoardCol | null => (key === "unscheduled" ? null : key);

const sortCards = (a: BoardItem, b: BoardItem) => a.order - b.order || a.shortId.localeCompare(b.shortId);
const newestShipped = (a: BoardItem, b: BoardItem) => (b.shippedAt ?? "").localeCompare(a.shippedAt ?? "") || sortCards(a, b);

// Why Public is locked on an unscheduled card (lib/roadmap onPublicRoadmapSql).
export const PUBLIC_HINT = "Shows on the roadmap once it's in Now, Next or Later, or Shipped.";

// A locked switch is off and disabled, and points at the sentence saying why.
export function PublicSwitch({ on, locked, describedBy, onClick }: {
  on: boolean;
  locked: boolean;
  describedBy: string;
  onClick: () => void;
}) {
  return locked
    ? <Switch on={false} disabled aria-describedby={describedBy} />
    : <Switch on={on} onClick={onClick} />;
}

// Gives each listed card `column`, and its place in the list as its order.
function placed(list: BoardItem[], column: BoardCol | null, orderedIds: string[]): BoardItem[] {
  const pos = new Map(orderedIds.map((id, i) => [id, i]));
  return list.map(i => {
    const p = pos.get(i.id);
    return p === undefined ? i : { ...i, column, order: p };
  });
}

// A public card's move to another roadmap column, waiting behind its Undo toast.
type Held = {
  id: string;
  from: { column: BoardCol | null; order: number };
  column: BoardCol;
  orderedIds: string[];
  toastId: number;
  undo: () => boolean;
  flush: () => void;
};

// The board with the held card back where it was.
const unheld = (list: BoardItem[], h: Held) => list.map(i => (i.id === h.id ? { ...i, ...h.from } : i));

// Read by screen readers, not shown.
const SR_ONLY: CSSProperties = { position: "absolute", width: 1, height: 1, overflow: "hidden", clipPath: "inset(50%)", whiteSpace: "nowrap" };

// When it's aimed for, or when it shipped.
export function Target({ it }: { it: BoardItem }) {
  if (it.shippedAt) return <span className="text-xs muted">Shipped {formatDate(it.shippedAt)}</span>;
  const t = targetText(it.targetDate, it.targetQuarter);
  return <span suppressHydrationWarning className={`text-xs ${t.late ? "inbox-late" : t.text === NO_TARGET ? "muted" : ""}`}>{t.text}</span>;
}

export function InitiativesBoard({ initial, canManage, lists, views: savedViews, team, canShare, arrHidden, meId, nowMs }: {
  initial: BoardItem[];
  canManage: boolean;
  /** What the filter's menus offer. */
  lists: RoadmapLists;
  views: SavedView[];
  /** The teammates a view can be shared with. */
  team: Teammate[];
  canShare: boolean;
  /** The role can't see ARR: amounts are stand-ins, and nothing filters or sorts by them. */
  arrHidden: boolean;
  meId: string;
  nowMs: number;
}) {
  const router = useRouter();
  const toast = useToast();
  const [items, setItems] = useState<BoardItem[]>(initial);
  // The demo's viewer may drag cards between the open lanes: the board shows
  // the move and saves nothing. Shipping stays out, since it emails people.
  const demo = useIsDemo();
  const canEdit = canManage || demo;

  // The view: what the filter lets through, and how it is laid out. All of it
  // lives in the URL (lib/views).
  const views = useViews("roadmap", savedViews, roadmapQuery);
  const view = useMemo(() => readRoadmap(views.params), [views.params]);
  const sort: Sort = arrHidden && view.sort === "arr" ? "order" : view.sort;
  const allFields = useMemo(() => roadmapFields(lists), [lists]);
  const fields = useMemo(() => (arrHidden ? allFields.filter(f => !f.arr) : allFields), [allFields, arrHidden]);
  const filter = useMemo(() => active(view.q, allFields, arrHidden), [view.q, allFields, arrHidden]);
  const [filterOpen, setFilterOpen] = useState(false);
  const [naming, setNaming] = useState(false);
  const setView = (patch: Partial<RoadmapView>, replace = false) => views.update(p => writeRoadmap({ ...readRoadmap(p), ...patch }), replace);
  // Cards move only where the lanes are stages in their own order.
  const canDrag = canEdit && view.as === "board" && view.group === "stage" && sort === "order";
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  // The ship-and-announce prompt for a card just dropped on Shipped.
  const [announce, setAnnounce] = useState<Announce | null>(null);
  // A public card dropped in another column, waiting on "Email followers?".
  const [asking, setAsking] = useState<{ card: BoardItem; base: BoardItem[]; column: BoardCol; orderedIds: string[] } | null>(null);
  // Where Move up / Move down left a card, for screen readers.
  const [placedSay, setPlacedSay] = useState("");
  const held = useRef<Held | null>(null);
  const server = useRef(initial);
  server.current = initial;

  // The server's board, with a held move still showing until it saves or is undone.
  const serverView = () => {
    const h = held.current;
    return h ? placed(server.current, h.column, h.orderedIds) : server.current;
  };

  useEffect(() => {
    const h = held.current;
    setItems(h ? placed(initial, h.column, h.orderedIds) : initial);
  }, [initial]);

  // Leaving the board saves a held move now, rather than on a timer nothing is
  // left to undo it from.
  useEffect(() => () => held.current?.flush(), []);

  const save = (fn: () => Promise<{ ok: boolean; error?: string }>) => {
    startTransition(async () => {
      // A throw (a dropped connection, a stale action after a redeploy) rolls
      // back like a refusal instead of leaving the move on screen.
      const r: { ok: boolean; error?: string } = await fn().catch(() => ({ ok: false }));
      if (!r.ok) {
        setError(r.error === "forbidden" ? "Your role can't edit the board." : "Something went wrong. The board wasn't changed. Try again.");
        setItems(serverView());
      } else {
        router.refresh();
      }
    });
  };

  const run = (optimistic: BoardItem[], fn: () => Promise<{ ok: boolean; error?: string }>) => {
    setError(null);
    setItems(optimistic);
    save(fn);
  };

  // Drops the held move; true when it stopped in time.
  function dropHeld(): boolean {
    const h = held.current;
    if (!h) return false;
    held.current = null;
    toast.dismiss(h.toastId);
    return h.undo();
  }

  // A public card landing in another roadmap column emails its followers, so
  // that move waits behind an Undo toast before it's saved, like a status email
  // (useStatusMove). Hiding or leaving the page saves it at once.
  function hold(card: BoardItem, column: BoardCol, orderedIds: string[]) {
    const pending = sendAfterDelay(() => {
      // Saving, on time or early: Undo is over.
      const h = held.current;
      held.current = null;
      if (h) toast.dismiss(h.toastId);
      save(() => reorderInitiatives(column, orderedIds));
    }, STATUS_EMAIL_DELAY_MS);
    const toastId = toast.show({
      message: movedMessage(column),
      duration: STATUS_EMAIL_DELAY_MS,
      action: {
        label: "Undo",
        onClick: () => {
          const h = held.current;
          if (h?.toastId !== toastId || !dropHeld()) return;
          setItems(list => unheld(list, h));
          toast.show({ message: MOVE_UNDONE });
        },
      },
    });
    held.current = { id: card.id, from: { column: card.column, order: card.order }, column, orderedIds, toastId, ...pending };
  }

  const shown = items.filter(i => passes(i, filter.q, allFields, meId, nowMs));
  const inOrder = (list: BoardItem[], key: string) =>
    sort !== "order" ? [...list].sort(compare(sort)) : [...list].sort(key === "shipped" ? newestShipped : sortCards);
  const byCol = (key: BoardKey, list = shown) => inOrder(list.filter(i => laneOf(i) === key), key);

  // Scale every initiative's revenue meter against the board's largest, so the
  // bars are comparable across columns. `|| 1` guards the empty board.
  const maxArr = items.reduce((n, i) => Math.max(n, i.arrAtStakeCents), 0) || 1;

  function togglePublic(id: string) {
    const cur = items.find(i => i.id === id);
    if (!cur) return;
    run(items.map(i => (i.id === id ? { ...i, isPublic: !i.isPublic } : i)),
      () => setInitiativePublic(id, !cur.isPublic));
  }

  // Dropping on Shipped marks the card shipped through the same update as the
  // edit panel's Status, so it drafts the changelog entry and offers to announce it.
  function ship(base: BoardItem[], card: BoardItem) {
    setError(null);
    setItems(base.map(i => (i.id === card.id ? { ...i, status: "shipped", shippedAt: new Date().toISOString() } : i)));
    save(async () => {
      const r = await updateInitiative(card.id, { status: "shipped" });
      if (r.ok && r.announce) setAnnounce(r.announce);
      return r;
    });
  }

  // Moves a card to `slot` of a lane as the board shows it now, the card
  // counted where it sits (null is the end). A drop and Move up / Move down
  // both land here, so they save the same way.
  function moveCard(id: string, targetKey: BoardKey, slot: number | null) {
    // The latest move of a card wins: its held move is dropped and this one
    // starts from where the card was. A held move of another card saves now.
    const h = held.current;
    let base = items;
    let undone = false;
    if (h && h.id === id) {
      if (dropHeld()) { base = unheld(items, h); undone = true; }
    } else h?.flush();
    const dragged = base.find(i => i.id === id);
    if (!dragged) return;

    // Only unshipped cards move, so this always ships one.
    if (targetKey === "shipped") {
      if (undone) toast.show({ message: MOVE_UNDONE });
      ship(base, dragged);
      return;
    }

    const target = colOf(targetKey);
    const inTarget = base.filter(i => laneOf(i) === targetKey).sort(sortCards);
    // The slot counts the lane as shown, a held card where it waits; the other
    // cards keep their order either way.
    const full = byCol(targetKey, items).map(i => i.id);
    const orderedIds = placeInLane(full, id, fullSlot(full, byCol(targetKey).map(i => i.id), id, slot));
    const noop = dragged.column === target && orderedIds.join() === inTarget.map(i => i.id).join();
    // Private and unscheduled cards (and moves within a column) email no one.
    const emails = target !== null && moveEmailsFollowers(dragged, target);

    if (undone && !emails) toast.show({ message: MOVE_UNDONE });
    if (noop) {
      if (undone) setItems(base);
      return;
    }

    setError(null);
    setItems(placed(base, target, orderedIds));
    if (!canManage) { noteDemoChange(toast.show); return; }
    if (emails && target !== null) {
      if (skipEmailConfirm()) hold(dragged, target, orderedIds);
      else setAsking({ card: dragged, base, column: target, orderedIds });
    } else save(() => reorderInitiatives(target, orderedIds));
  }

  const LANE_KEYS = COLUMNS.map(c => c.key);
  const laneLabel = (k: BoardKey) => COLUMNS.find(c => c.key === k)?.label ?? k;
  const boardRef = useRef<HTMLDivElement>(null);
  const snapshot = useFlip(boardRef);

  // The drag's index counts the lane without the dragged card; moveCard's
  // slot counts it where it sits.
  function dropAt(id: string, lane: BoardKey, index: number) {
    const shown = byCol(lane).map(i => i.id);
    const from = shown.indexOf(id);
    snapshot();
    moveCard(id, lane, from !== -1 && from <= index ? index + 1 : index);
  }

  const { drag, ghost, ghostEl, onPointerDown, onKeyDown } = useCardDrag<BoardKey>({
    root: boardRef,
    lanes: LANE_KEYS,
    canDrop: lane => canManage || (demo && lane !== "shipped"),
    onDrop: dropAt,
    beforeMove: snapshot,
    say: setPlacedSay,
  });

  // A card lifted by keyboard re-mounts as it changes lane: keep focus on it.
  useLayoutEffect(() => {
    if (drag?.mode !== "keys") return;
    const link = boardRef.current?.querySelector<HTMLElement>(`[data-card="${drag.id}"] a`);
    if (link && document.activeElement !== link) link.focus();
  }, [drag]);

  const dragged = drag ? items.find(i => i.id === drag.id) ?? null : null;

  // A lane as it shows: while a card is up, the others close ranks around its
  // slot. A pointer drag keeps the card's own node, hidden, where it started
  // (iOS stops sending touch events to a node that leaves the page).
  type Lane = { key: string; label: string; hint?: string; items: BoardItem[] };
  type Entry = { kind: "card" | "lifted" | "source"; it: BoardItem } | { kind: "slot" };
  function laneView(key: string, list: BoardItem[]): Entry[] {
    if (!drag || !dragged) return list.map(it => ({ kind: "card", it }));
    const out: Entry[] = list.filter(i => i.id !== drag.id).map(it => ({ kind: "card", it }));
    if (drag.lane === key) {
      out.splice(Math.min(drag.index, out.length), 0, drag.mode === "keys" ? { kind: "lifted", it: dragged } : { kind: "slot" });
    }
    if (drag.mode === "pointer" && laneOf(dragged) === key) out.push({ kind: "source", it: dragged });
    return out;
  }

  // The card's face: the link that opens it, and its Public and Move controls.
  function cardFace(it: BoardItem, lane: Lane, idx: number, movable: boolean, ghost = false) {
    const colItems = lane.items;
    // Customers can't see an unscheduled card, so Public is locked
    // there (one already public can still be switched off).
    const hidden = laneOf(it) === "unscheduled";
    const locked = hidden && !it.isPublic;
    return (
      <Card
        className="init-card"
        style={it.color ? ({ "--init": it.color } as CSSProperties) : undefined}
      >
        {/* A real link, so keyboard and touch open the card. The
            link itself isn't draggable, so a pointer drag still
            picks up the whole card. */}
        <Link
          href={`/initiatives/${it.id}`}
          draggable={false}
          tabIndex={ghost ? -1 : undefined}
          aria-describedby={movable && !ghost ? "board-kb-hint" : undefined}
          onKeyDown={movable && !ghost ? (e => onKeyDown(e, it.id, drag?.id === it.id ? drag.lane : laneOf(it), it.name, laneLabel)) : undefined}
          className="col gap-2"
          style={{
            padding: canManage ? "12px 12px 10px" : 12,
            color: "inherit",
            textDecoration: "none",
            borderRadius: "inherit",
            cursor: movable ? "grab" : undefined,
          }}
        >
          <div className="row gap-2 center" style={{ minWidth: 0 }}>
            <span aria-hidden style={{ width: 9, height: 9, borderRadius: "50%", background: it.color ?? "var(--text)", flexShrink: 0 }} />
            <span className="text-sm" style={{ fontWeight: 500, lineHeight: 1.35, flex: 1, overflowWrap: "anywhere" }}>{it.name}</span>
          </div>
          <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
            <span className="text-2xs mono muted">{it.shortId}</span>
            <InitiativeStatusPill status={it.status} />
            {view.group !== "stage" && laneOf(it) !== "shipped" && <span className="text-2xs muted">{laneLabel(laneOf(it))}</span>}
          </div>
          {/* Revenue at stake: the same "$ + tonal meter" unit
              as the inbox, rolled up to the initiative. Shown
              whenever there's open feedback; "ARR not set" when
              those accounts have no ARR (never a bare "$0"). */}
          {it.accountCount > 0 && (
            <div
              className="col gap-1"
              title={it.arrAtStakeCents > 0
                ? `${formatArr(it.arrAtStakeCents, " ARR")} across ${it.accountCount} ${it.accountCount === 1 ? "customer" : "customers"}, each counted once`
                : `${it.accountCount} ${it.accountCount === 1 ? "customer" : "customers"} asked or voted, ARR not set`}
            >
              <div className="row between center gap-2">
                <span className="text-xs" style={{ color: "var(--text)" }}>
                  {it.arrAtStakeCents > 0 ? (
                    <><span className="mono" style={{ fontWeight: 500 }}>{formatArr(it.arrAtStakeCents)}</span> ARR asking</>
                  ) : (
                    <span className="muted">ARR not set</span>
                  )}
                </span>
                <span className="text-2xs muted" style={{ flexShrink: 0 }}>
                  {it.accountCount} {it.accountCount === 1 ? "customer" : "customers"}
                </span>
              </div>
              {it.arrAtStakeCents > 0 && !isMaskedArr(it.arrAtStakeCents) && (
                <span className="arr-meter" aria-hidden>
                  <span
                    className="arr-meter-fill"
                    style={{ transform: `scaleX(${Math.max(0.03, Math.min(1, it.arrAtStakeCents / maxArr))})` }}
                  />
                </span>
              )}
            </div>
          )}
          <div className="row between center" style={{ flexWrap: "wrap", gap: 6 }}>
            <span className="text-xs muted truncate">{it.ownerName ?? "Unassigned"}</span>
            <Target it={it} />
          </div>
        </Link>
        {canManage && (
          <div
            className="col gap-1"
            style={{ margin: "0 12px", padding: "8px 0 12px", borderTop: "1px solid var(--line, var(--hair))" }}
            draggable={false}
          >
            <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
              {/* The label names the switch for screen readers. */}
              <label className="row gap-2 center" style={{ cursor: locked ? "default" : "pointer" }}>
                <PublicSwitch
                  on={it.isPublic}
                  locked={locked}
                  describedBy={`pub-hint-${it.id}`}
                  onClick={() => togglePublic(it.id)}
                />
                <span className="text-xs muted">Public</span>
              </label>
              <span className="row gap-1 center" style={{ marginLeft: "auto" }}>
                {/* Reordering without a drag, for keyboards and touch.
                    At an end the button stays focusable and does nothing. */}
                {movable && colItems.length > 1 && ([-1, 1] as const).map(step => {
                  const dir = step < 0 ? "up" : "down";
                  const end = step < 0 ? idx === 0 : idx === colItems.length - 1;
                  return (
                    <button
                      key={dir}
                      type="button"
                      className="btn ghost icon-only"
                      aria-label={`Move ${it.name} ${dir}`}
                      aria-disabled={end || undefined}
                      title={end ? undefined : `Move ${dir}`}
                      onClick={e => {
                        if (end) return;
                        const btn = e.currentTarget;
                        // Reordering can re-insert this card's node, which drops focus: put it back.
                        snapshot();
                        flushSync(() => moveCard(it.id, laneOf(it), step < 0 ? idx - 1 : idx + 2));
                        btn.focus();
                        setPlacedSay(`${it.name} is ${step < 0 ? idx : idx + 2} of ${colItems.length} in ${lane.label}.`);
                      }}
                      style={{ width: 24, height: 24, padding: 0, ...(end ? { opacity: 0.35, pointerEvents: "none" } : null) }}
                    >
                      <Ic.chevD aria-hidden style={{ width: 12, height: 12, transform: step < 0 ? "rotate(180deg)" : undefined }} />
                    </button>
                  );
                })}
              </span>
            </div>
            {hidden && <span id={`pub-hint-${it.id}`} className="text-2xs muted">{PUBLIC_HINT}</span>}
          </div>
        )}
      </Card>
    );
  }

  const lanes: Lane[] = view.group === "stage"
    ? COLUMNS.map(c => ({ ...c, items: byCol(c.key) }))
    : lanesBy(shown, view.group).map(l => ({ ...l, items: inOrder(l.items, l.key) }));

  return (
    <div className="col gap-3">
      <span aria-live="polite" style={SR_ONLY}>{placedSay}</span>
      <span id="board-kb-hint" style={SR_ONLY}>Press Space to pick the card up and move it with the arrow keys.</span>
      {error && <span className="text-xs" style={{ color: "var(--err-text)" }}>{error}</span>}
      {items.length > 0 && (
        <>
          <div className={vcss.bar}>
            <ViewMenu label="Roadmap view" presets={PRESETS} preset="all" views={views.all} view={views.view}
              onPreset={() => views.open(null)} onView={views.open} onNew={views.changed ? () => setNaming(true) : undefined} />
            <FilterButton q={view.q} fields={fields} count={filter.count} shown={shown.length} total={items.length} open={filterOpen} onOpen={setFilterOpen} onChange={(q, replace) => setView({ q }, replace)} />
            <DisplayMenu rows={[
              { label: "Show as", value: view.as, options: [{ value: "board", label: "Board" }, { value: "list", label: "List" }], onChange: v => setView({ as: v as As }) },
              { label: "Group by", value: view.group, options: view.as === "board" ? GROUPS.filter(g => g.value !== "none") : GROUPS, onChange: v => setView({ group: v as GroupBy }) },
              { label: "Sort by", value: sort, options: SORTS.filter(o => !(arrHidden && o.arr)), onChange: v => setView({ sort: v as Sort }) },
            ]} />
            <ViewActions views={views} team={team} canShare={canShare || demo} naming={naming} onNaming={setNaming} />
          </div>
          <ViewNotes says={describe(filter.q, allFields)} onFilter={() => setFilterOpen(true)} skippedArr={filter.skippedArr} inView={!!views.view} missing={views.missing} />
        </>
      )}
      {/* Empty board: name the next step (the .inbox-empty styles are the app's empty state). */}
      {items.length === 0 && (
        <Card>
          <div className="inbox-empty quiet">
            <p className="inbox-empty-head">No roadmap items yet</p>
            <p className="inbox-empty-sub">
              {canManage ? (
                <>Start one with <strong style={{ fontWeight: 600 }}>New roadmap item</strong>.</>
              ) : "Admins and PMs create roadmap items."}
            </p>
          </div>
        </Card>
      )}
      {items.length > 0 && shown.length === 0 && (
        <Card>
          <div className="inbox-empty quiet">
            <p className="inbox-empty-head">No roadmap items match</p>
            <Btn sm onClick={() => setView({ q: EMPTY })}>Clear the filter</Btn>
          </div>
        </Card>
      )}
      {canDrag && shown.length > 0 && (
        <span className="board-hint-touch text-xs muted">Press and hold a card to move it.</span>
      )}
      {asking && (
        <EmailMoveConfirm
          name={asking.card.name}
          followers={asking.card.followers}
          target={asking.column}
          onMove={() => { const a = asking; setAsking(null); hold(a.card, a.column, a.orderedIds); }}
          onCancel={() => { const a = asking; setAsking(null); setItems(a.base); }}
        />
      )}
      {view.as === "list" && shown.length > 0 && <RoadmapList lanes={lanes} group={view.group} arrHidden={arrHidden} />}
      {view.as === "board" && (shown.length > 0 || items.length === 0) && <div className="board-cols" ref={boardRef}>
        {lanes.map(c => {
          const entries = laneView(c.key, c.items);
          const isColTarget = drag?.mode === "pointer" && drag.lane === c.key;
          // Shipped runs full width under the board, its cards on the board's
          // own grid (each padded as a column pads its cards, so they line up).
          // It's ordered by ship date, so its cards don't drag.
          const shipped = c.key === "shipped";
          const movable = canDrag && !shipped;
          return (
            <div key={c.key} className="col gap-2" style={shipped ? { gridColumn: "1 / -1" } : undefined}>
              <div className="col gap-0" style={{ padding: "2px 2px 6px" }}>
                <span className="serif text-md">{c.label}</span>
                {c.hint && <span className="text-xs muted">{c.hint}</span>}
              </div>
              {shipped && announce && (
                <div style={{ maxWidth: 560 }}>
                  <AnnouncePrompt announce={announce} onClose={() => setAnnounce(null)} />
                </div>
              )}
              <div
                className={`board-lane ${shipped ? "board-cols" : "col gap-2"}${isColTarget ? " is-target" : ""}`}
                data-lane={c.key}
                data-lane-grid={shipped || undefined}
                style={{
                  minHeight: 80,
                  borderRadius: shipped ? "var(--r-md)" : "var(--r-xl)",
                  padding: shipped ? 0 : 4,
                }}
              >
                {entries.every(e => e.kind === "source") && (
                  <div style={{ gridColumn: "1 / -1", margin: shipped ? 4 : 0, border: "1px dashed var(--line, var(--hair))", borderRadius: "var(--r-sm)", padding: 14, textAlign: "center" }}>
                    <span className="text-xs muted">{canManage && canDrag ? (shipped ? "Drop a card here to mark it shipped" : "Drop here") : "—"}</span>
                  </div>
                )}
                {entries.map(e => {
                  if (e.kind === "slot") {
                    return (
                      <div key="__slot" data-slot data-flip="__slot" style={shipped ? { padding: 4 } : undefined}>
                        <div className="board-slot" style={{ height: drag?.height ?? 0 }} />
                      </div>
                    );
                  }
                  const it = e.it;
                  const idx = c.items.indexOf(it);
                  const source = e.kind === "source";
                  const lifted = e.kind === "lifted";
                  return (
                    <div
                      key={it.id}
                      data-card={source ? undefined : it.id}
                      data-flip={source ? undefined : it.id}
                      className={`board-card${movable ? " movable" : ""}${source ? " drag-source" : ""}${lifted ? " lifted" : ""}`}
                      style={shipped ? { padding: 4 } : undefined}
                      onPointerDown={movable ? (ev => onPointerDown(ev, it.id, laneOf(it))) : undefined}
                    >
                      {cardFace(it, c, idx, movable)}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>}
      {ghost && dragged && createPortal(
        <div ref={ghostEl} className="drag-ghost" style={{ left: ghost.left, top: ghost.top, width: ghost.width }} aria-hidden="true">
          {cardFace(dragged, lanes.find(l => l.key === laneOf(dragged))!, 0, false, true)}
        </div>,
        document.body,
      )}
    </div>
  );
}

/** The board's lanes while it loads: the same grid and headings, a couple of card-sized blocks in each. */
export function InitiativesBoardSkeleton() {
  return (
    <div className="board-cols">
      {COLUMNS.map(c => {
        const shipped = c.key === "shipped";
        return (
          <div key={c.key} className="col gap-2" style={shipped ? { gridColumn: "1 / -1" } : undefined}>
            <div className="col gap-0" style={{ padding: "2px 2px 6px" }}>
              <span className="serif text-md">{c.label}</span>
              <span className="text-xs muted">{c.hint}</span>
            </div>
            <div className={shipped ? "board-cols" : "col gap-2"} style={{ padding: shipped ? 0 : 4 }}>
              {[0, 1].map(i => (
                <div key={i} style={shipped ? { padding: 4 } : undefined}>
                  <SkeletonBlock height={128} style={{ borderRadius: "var(--r-md)" }} />
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
