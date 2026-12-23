"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Btn, Ic } from "@crumb/ui";
import type { Announce } from "@/lib/changelog";
import { AnnouncePrompt } from "@/app/(app)/changelog/Announce";
import { setInitiativePublic, updateInitiative } from "../actions";
import { CONFIDENCE, CONFIDENCE_LABEL, quarterLabel, quarterOf, quarterOptions } from "@/lib/roadmap-timeline";
import { PUBLIC_HINT, PublicSwitch, type BoardCol } from "../InitiativesBoard";
import { Info } from "@/app/(app)/insights/charts";
import { PRESET_COLORS } from "../presetColors";
import { moveEmailsFollowers, useColumnMove } from "../useColumnMove";
import { EmailMoveConfirm, skipEmailConfirm } from "../EmailMoveConfirm";

// "Set aside" (stored as 'parked') is just a status: selecting it here is the
// same as the old "Park" button, so there's no separate control. It reads like
// a request's Set aside, so one word means one thing.
const STATUSES = [
  { value: "open",        label: "Open" },
  { value: "in_progress", label: "In progress" },
  { value: "shipped",     label: "Shipped" },
  { value: "parked",      label: "Set aside" },
];

type Patch = {
  name?: string;
  description?: string | null;
  internalNotes?: string | null;
  status?: string;
  color?: string | null;
  ownerWorkspaceUserId?: string | null;
  trackedEventNames?: string[] | null;
  targetQuarter?: string | null;
  targetDate?: string | null;
  confidence?: string | null;
};

// A throw (a dropped connection, a stale action after a redeploy) is handled
// as a refusal, so the error shows instead of the edit sitting there as saved.
const THREW = { ok: false as const, error: "" };

function humanError(code: string): string {
  switch (code) {
    case "name_required":        return "Name can't be empty.";
    case "name_too_long":        return "Name is too long.";
    case "description_too_long": return "Description is too long.";
    case "notes_too_long":       return "Internal notes are too long.";
    case "bad_color":            return "That's not a valid color.";
    case "bad_date":             return "That's not a valid date.";
    case "bad_quarter":          return "Pick a quarter from the list.";
    case "bad_confidence":       return "Pick a confidence from the list.";
    case "bad_owner":            return "That teammate isn't in this workspace.";
    case "forbidden":            return "Only admins and PMs can edit roadmap items.";
    default:                     return "Couldn't save. Try again.";
  }
}

const COLUMN_NAME: Record<string, string> = { "": "Unscheduled", now: "Now", next: "Next", later: "Later" };

// Mirror of the server-side normalization in updateInitiative: trim, drop
// empties, cap each name + the list, dedupe (event names are case-sensitive).
// Applied client-side so chips display exactly what gets stored.
const EVENT_NAME_MAX = 64;
const EVENT_LIST_MAX = 20;
function normalizeEvents(list: string[]): string[] {
  return Array.from(new Set(
    list.map(s => s.trim()).filter(Boolean).map(s => s.slice(0, EVENT_NAME_MAX)),
  )).slice(0, EVENT_LIST_MAX);
}

export function EditPanel({
  initiative,
  members,
  eventOptions,
  canManage,
}: {
  initiative: {
    id: string;
    name: string;
    description: string | null;
    internalNotes: string | null;
    status: string;
    color: string | null;
    ownerWorkspaceUserId: string | null;
    trackedEventNames: string[] | null;
    roadmapColumn: BoardCol | null;
    isPublic: boolean;
    followers: number;
    targetQuarter: string | null;
    targetDate: string | null;
    confidence: string | null;
  };
  members: Array<{ id: string; name: string }>;
  eventOptions: Array<{ name: string; count: number }>;
  canManage: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(initiative.name);
  const [description, setDescription] = useState(initiative.description ?? "");
  const [notes, setNotes] = useState(initiative.internalNotes ?? "");
  const [status, setStatus] = useState(initiative.status);
  const [color, setColor] = useState<string | null>(initiative.color);
  const [ownerId, setOwnerId] = useState<string>(initiative.ownerWorkspaceUserId ?? "");
  const [tracked, setTracked] = useState<string[]>(initiative.trackedEventNames ?? []);
  const [eventDraft, setEventDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // Set when the roadmap item just shipped with its changelog entry unsent.
  const [announce, setAnnounce] = useState<Announce | null>(null);
  // A Column pick that emails followers, waiting on "Email followers?".
  const [asking, setAsking] = useState<BoardCol | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const [isPublic, setIsPublic] = useState(initiative.isPublic);
  const [quarter, setQuarter] = useState(initiative.targetQuarter ?? "");
  const [day, setDay] = useState(initiative.targetDate ?? "");
  const [confidence, setConfidence] = useState(initiative.confidence ?? "");
  // The board's Now / Next / Later without a drag. Moving a public initiative
  // waits behind Undo before its followers are emailed, as a drop does.
  const column = useColumnMove({
    id: initiative.id,
    column: initiative.roadmapColumn,
    isPublic,
    followers: initiative.followers,
    onSaved: () => setSaved(true),
  });

  if (!canManage) return null;

  if (!editing) {
    return (
      <div className="col gap-2" style={{ alignItems: "flex-end", maxWidth: 560 }}>
        <Btn icon={<Ic.settings style={{ width: 12, height: 12 }} />} onClick={() => setEditing(true)}>
          Edit
        </Btn>
        {/* "Done" right after shipping still leaves the announce prompt up. */}
        {announce && <AnnouncePrompt announce={announce} onClose={() => setAnnounce(null)} />}
      </div>
    );
  }

  // Every field auto-saves — there's no Save/Cancel. Each control sends just
  // its own patch; the header + board refresh to reflect it.
  function persist(patch: Patch) {
    setError(null);
    setSaved(false);
    startTransition(async () => {
      const r = await updateInitiative(initiative.id, patch).catch(() => THREW);
      if (r.ok) { setSaved(true); if (r.announce) setAnnounce(r.announce); router.refresh(); }
      else setError(humanError(r.error));
    });
  }

  function commitName() {
    const trimmed = name.trim();
    if (!trimmed) { setName(initiative.name); setError("Name can't be empty, so it was reverted."); return; }
    if (trimmed === initiative.name) return;
    persist({ name: trimmed });
  }
  function commitDescription() {
    const next = description.trim() || null;
    if ((next ?? "") === (initiative.description ?? "")) return;
    persist({ description: next });
  }
  function commitNotes() {
    const next = notes.trim() || null;
    if ((next ?? "") === (initiative.internalNotes ?? "")) return;
    persist({ internalNotes: next });
  }
  // Tracked events are managed as chips. Every add/remove normalizes the set
  // and auto-saves, but only when it actually changed (each control sends just
  // its own patch — same idiom as the other fields).
  function saveEvents(next: string[]) {
    const cleaned = normalizeEvents(next);
    const unchanged = cleaned.length === tracked.length && cleaned.every((n, i) => n === tracked[i]);
    if (unchanged) return;
    setTracked(cleaned);
    persist({ trackedEventNames: cleaned.length ? cleaned : null });
  }
  function addEvents(raw: string) {
    // Split on comma so a pasted "a, b, c" becomes three chips.
    const parts = raw.split(",");
    if (!parts.some(p => p.trim())) return;
    saveEvents([...tracked, ...parts]);
  }
  function commitDraft() {
    if (!eventDraft.trim()) { setEventDraft(""); return; }
    addEvents(eventDraft);
    setEventDraft("");
  }
  function pickStatus(v: string) {
    setStatus(v);
    if (v !== "shipped") setAnnounce(null);
    persist({ status: v });
  }
  function pickOwner(v: string) { setOwnerId(v); persist({ ownerWorkspaceUserId: v || null }); }
  function pickColor(c: string) { if (c === color) return; setColor(c); persist({ color: c }); }
  function pickColumn(v: string) {
    setSaved(false);
    const next = (v || null) as BoardCol | null;
    const from = { column: initiative.roadmapColumn, isPublic, followers: initiative.followers };
    if (next !== null && moveEmailsFollowers(from, next) && !skipEmailConfirm()) setAsking(next);
    else column.move(next);
  }
  function togglePublic() {
    const next = !isPublic;
    setIsPublic(next);
    setError(null);
    setSaved(false);
    startTransition(async () => {
      const r = await setInitiativePublic(initiative.id, next).catch(() => THREW);
      if (r.ok) { setSaved(true); router.refresh(); }
      else { setIsPublic(!next); setError(humanError(r.error)); }
    });
  }
  // Shipped is a status, so it's the Column too (as on the board): picking it
  // ships the roadmap item, and while shipped the Column waits on its Status.
  const shipped = status === "shipped";
  // Customers see a public roadmap item only once it's scheduled or shipped.
  const locked = !shipped && column.shown === null && !isPublic;

  return (
    <div
      className="col gap-3"
      style={{
        background: "var(--cream)",
        border: "1px solid var(--line)",
        borderRadius: "var(--r-md)",
        padding: 16,
        maxWidth: 560,
      }}
    >
      <div className="row between center">
        <span className="eyebrow">Edit roadmap item</span>
        <span className="text-2xs muted">{pending || column.saving ? "Saving…" : saved ? "Saved" : "Auto-saves"}</span>
      </div>

      <div className="col gap-1">
        <label className="eyebrow" htmlFor="ed-name">Name</label>
        <input
          id="ed-name"
          value={name}
          onChange={e => setName(e.target.value)}
          onBlur={commitName}
          onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
          maxLength={120}
          className="input"
        />
      </div>
      <div className="col gap-1">
        <label className="eyebrow" htmlFor="ed-desc">Description</label>
        <textarea
          id="ed-desc"
          value={description}
          onChange={e => setDescription(e.target.value)}
          onBlur={commitDescription}
          rows={3}
          className="input"
        />
        <span id="ed-desc-help" className="text-2xs muted">Shown on the roadmap if public.</span>
      </div>
      <div className="col gap-1">
        <label className="eyebrow" htmlFor="ed-notes">Internal notes</label>
        <textarea
          id="ed-notes"
          value={notes}
          onChange={e => setNotes(e.target.value)}
          onBlur={commitNotes}
          rows={3}
          aria-describedby="ed-notes-help"
          className="input"
        />
        <span id="ed-notes-help" className="text-2xs muted">Team only. Never shown to customers.</span>
      </div>
      <div className="col gap-1">
        <label className="eyebrow" htmlFor="ed-status">Status</label>
        <select id="ed-status" value={status} onChange={e => pickStatus(e.target.value)} className="input">
          {STATUSES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
      </div>
      {announce && <AnnouncePrompt announce={announce} onClose={() => setAnnounce(null)} />}
      <div className="col gap-1">
        <label className="eyebrow" htmlFor="ed-column">Column</label>
        <select
          id="ed-column"
          value={shipped ? "shipped" : column.shown ?? ""}
          onChange={e => (e.target.value === "shipped" ? pickStatus("shipped") : pickColumn(e.target.value))}
          disabled={shipped}
          aria-describedby={shipped ? "ed-column-help" : undefined}
          className="input"
        >
          <option value="">Unscheduled</option>
          <option value="now">Now</option>
          <option value="next">Next</option>
          <option value="later">Later</option>
          <option value="shipped">Shipped</option>
        </select>
        {shipped ? (
          <span id="ed-column-help" className="text-2xs muted">
            It stays in Shipped while its status is Shipped. Change the status to move it back to {COLUMN_NAME[column.shown ?? ""]}.
          </span>
        ) : null}
        {asking && (
          <EmailMoveConfirm
            name={initiative.name}
            followers={initiative.followers}
            target={asking}
            onMove={() => { const next = asking; setAsking(null); column.move(next); }}
            onCancel={() => setAsking(null)}
          />
        )}
      </div>
      <div className="row gap-3" style={{ flexWrap: "wrap" }}>
        <div className="col gap-1" style={{ flex: "1 1 140px" }}>
          <span className="row center"><label className="eyebrow" htmlFor="ed-day">Target date</label> <Info label="Who sees the target date">Your team sees the day. Customers see only the quarter.</Info></span>
          <input
            id="ed-day" type="date" className="input" value={day}
            onChange={e => setDay(e.target.value)}
            onBlur={() => {
              if (day === (initiative.targetDate ?? "")) return;
              if (day) setQuarter(quarterOf(new Date(`${day}T12:00:00Z`)));
              persist({ targetDate: day || null });
            }}
          />
        </div>
        <div className="col gap-1" style={{ flex: "1 1 140px" }}>
          <label className="eyebrow" htmlFor="ed-quarter">Quarter</label>
          <select id="ed-quarter" value={quarter} disabled={!!day} onChange={e => { setQuarter(e.target.value); persist({ targetQuarter: e.target.value || null }); }} className="input">
            <option value="">Not dated</option>
            {quarterOptions(new Date(), initiative.targetQuarter).map(q => <option key={q} value={q}>{quarterLabel(q)}</option>)}
          </select>
        </div>
        <div className="col gap-1" style={{ flex: "1 1 140px" }}>
          <label className="eyebrow" htmlFor="ed-confidence">Confidence</label>
          <select id="ed-confidence" value={confidence} onChange={e => { setConfidence(e.target.value); persist({ confidence: e.target.value || null }); }} className="input">
            <option value="">Not set</option>
            {CONFIDENCE.map(c => <option key={c} value={c}>{CONFIDENCE_LABEL[c].replace(" confidence", "")}</option>)}
          </select>
        </div>
      </div>
      <div className="col gap-1">
        <span className="eyebrow">Public</span>
        {/* The label names the switch for screen readers. */}
        <label className="row gap-2 center" style={{ alignSelf: "flex-start", cursor: locked ? "default" : "pointer" }}>
          <PublicSwitch on={isPublic} locked={locked} describedBy="ed-public-help" onClick={togglePublic} />
          <span className="text-sm">Show on the customer roadmap</span>
        </label>
        <span id="ed-public-help" className="text-2xs muted">
          {!shipped && column.shown === null
            ? PUBLIC_HINT
            : "Public roadmap items show on the roadmap in the widget, where customers can follow them."}
        </span>
      </div>
      <div className="col gap-1">
        <label className="eyebrow" htmlFor="ed-owner">Owner</label>
        <select id="ed-owner" value={ownerId} onChange={e => pickOwner(e.target.value)} className="input">
          <option value="">Unassigned</option>
          {members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
      </div>
      <div className="col gap-1">
        <span className="eyebrow">Color</span>
        <div className="row gap-2" style={{ flexWrap: "wrap" }}>
          {PRESET_COLORS.map(c => (
            <button
              key={c}
              type="button"
              aria-label={`Pick ${c}`}
              aria-pressed={color === c}
              onClick={() => pickColor(c)}
              style={{
                width: 24, height: 24, borderRadius: "50%", background: c,
                border: color === c ? "2px solid var(--ink)" : "1px solid var(--line)",
                cursor: "pointer", padding: 0,
              }}
            />
          ))}
        </div>
      </div>

      <div className="col gap-1">
        <label className="eyebrow" htmlFor="ed-tracked">Tracked usage events</label>
        {tracked.length > 0 && (
          <div className="row gap-1" style={{ flexWrap: "wrap", marginBottom: 2 }}>
            {tracked.map(name => (
              <span
                key={name}
                className="row center gap-1"
                style={{
                  background: "var(--paper)",
                  border: "1px solid var(--line)",
                  borderRadius: "var(--r-sm)",
                  padding: "2px 4px 2px 8px",
                }}
              >
                <span className="mono text-xs">{name}</span>
                <button
                  type="button"
                  aria-label={`Remove ${name}`}
                  onClick={() => saveEvents(tracked.filter(n => n !== name))}
                  // A 25px hit area around the 11px icon; the margin keeps the chip's size.
                  style={{ background: "none", border: 0, padding: 7, margin: -5, cursor: "pointer", color: "var(--mute)", display: "inline-flex" }}
                >
                  <Ic.x style={{ width: 11, height: 11 }} />
                </button>
              </span>
            ))}
          </div>
        )}
        <input
          id="ed-tracked"
          list="ed-tracked-options"
          value={eventDraft}
          onChange={e => {
            const v = e.target.value;
            // A comma (typed or pasted) commits everything before the last one
            // as chips and keeps the rest as the live draft.
            if (v.includes(",")) {
              const idx = v.lastIndexOf(",");
              addEvents(v.slice(0, idx));
              setEventDraft(v.slice(idx + 1));
            } else {
              setEventDraft(v);
            }
          }}
          onBlur={commitDraft}
          onKeyDown={e => {
            if (e.key === "Enter") { e.preventDefault(); commitDraft(); }
            else if (e.key === "Backspace" && !eventDraft && tracked.length) {
              saveEvents(tracked.slice(0, -1));
            }
          }}
          placeholder={tracked.length >= EVENT_LIST_MAX ? "Max 20 events" : tracked.length ? "Add another…" : "export.csv"}
          disabled={tracked.length >= EVENT_LIST_MAX}
          className="input"
        />
        <datalist id="ed-tracked-options">
          {eventOptions.filter(o => !tracked.includes(o.name)).map(o => (
            <option key={o.name} value={o.name} label={`${o.count.toLocaleString()}×`} />
          ))}
        </datalist>
        <span className="text-2xs muted">
          {eventOptions.length
            ? "Pick from crumb.track() events seen in the last 90 days, or type a new name. When this ships, the page shows adoption before vs after."
            : "Type a crumb.track() event name, then press Enter or comma to add each. When this ships, the page shows adoption before vs after."}
        </span>
      </div>

      {error && <span className="text-xs" style={{ color: "var(--err-text)" }}>{error}</span>}

      <div className="row" style={{ justifyContent: "flex-end" }}>
        <Btn variant="primary" onClick={() => setEditing(false)} disabled={pending}>Done</Btn>
      </div>
    </div>
  );
}
