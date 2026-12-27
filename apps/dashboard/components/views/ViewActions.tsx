"use client";

import { useRef, useState } from "react";
import { Avatar, Btn, Ic } from "@crumb/ui";
import { useConfirm } from "@/components/confirm";
import { useToast } from "@/components/toast";
import type { Audience, SavedView } from "@/lib/views/url";
import { Popover } from "./Popover";
import type { Views } from "./useViews";
import css from "./views.module.css";
import { firstLetter } from "@/lib/cut";

export type Teammate = { id: string; name: string };
const CHOICES: ReadonlyArray<{ value: Audience; label: string }> = [{ value: "everyone", label: "Everyone" }, { value: "some", label: "Specific people" }, { value: "me", label: "Just me" }];
const initials = (name: string) => name.split(/\s+/).map(w => firstLetter(w)).slice(0, 2).join("");

/** One choice: everyone, specific people, or just me. */
function Who({ audience, people, team, onChange }: { audience: Audience; people: readonly string[]; team: readonly Teammate[]; onChange: (a: Audience, people: string[]) => void }) {
  return (
    <>
      <div role="radiogroup" aria-label="Who can open it" className={css.who} onKeyDown={e => {
        const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
        if (!by) return;
        e.preventDefault();
        const next = CHOICES[(CHOICES.findIndex(c => c.value === audience) + by + CHOICES.length) % CHOICES.length]!;
        onChange(next.value, [...people]);
        e.currentTarget.querySelector<HTMLElement>(`[data-who="${next.value}"]`)?.focus();
      }}>
        {CHOICES.map(c => {
          const on = c.value === audience;
          return (
            <button key={c.value} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} data-who={c.value} className={css.opt} onClick={() => onChange(c.value, [...people])}>
              {on ? <Ic.check className={css.tick} aria-hidden /> : <span className={css.tick} />}{c.label}
            </button>
          );
        })}
      </div>
      {audience === "some" && (
        <div role="group" aria-label="People" className={css.people}>
          {team.map(t => {
            const on = people.includes(t.id);
            return (
              <button key={t.id} type="button" role="checkbox" aria-checked={on} className={css.opt} onClick={() => onChange("some", on ? people.filter(x => x !== t.id) : [...people, t.id])}>
                <Avatar size="sm">{initials(t.name)}</Avatar><span className={css.name}>{t.name}</span>{on && <Ic.check className={css.tick} aria-hidden />}
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}

const forWhom = (v: SavedView) =>
  v.audience === "everyone" ? " for everyone"
  : v.audience === "some" && v.people.length ? ` for ${v.people.length} ${v.people.length === 1 ? "person" : "people"}` : "";

/** What can be done with the view on screen: undo or save a change, or share it. */
export function ViewActions({ views, team, canShare, naming, onNaming }: {
  views: Views;
  team: readonly Teammate[];
  /** May share a view, not only keep it. */
  canShare: boolean;
  /** The New view panel is open. */
  naming: boolean;
  onNaming: (open: boolean) => void;
}) {
  const { view, changed, pending } = views;
  const toast = useToast();
  const confirm = useConfirm();
  const [panel, setPanel] = useState<"save" | "share" | null>(null);
  const [name, setName] = useState("");
  const [draft, setDraft] = useState<{ audience: Audience; people: string[] }>({ audience: "me", people: [] });
  const busy = useRef(false);
  const mayUpdate = !!view?.mine && (view.audience === "me" || canShare);

  async function copy(v: SavedView) {
    try {
      await navigator.clipboard.writeText(views.link(v));
      toast.show({ message: "Link copied." });
    } catch {
      toast.show({ message: "Couldn't copy the link.", tone: "error" });
    }
    setPanel(null);
  }
  async function make() {
    if (!name.trim() || busy.current) return;
    busy.current = true;
    const ok = await views.create(name.trim(), draft.audience, draft.audience === "some" ? draft.people : []);
    busy.current = false;
    if (ok) onNaming(false);
  }
  const startNew = () => { setPanel(null); setName(""); setDraft({ audience: "me", people: [] }); onNaming(true); };

  const form = (
    <form className={css.form} onSubmit={e => { e.preventDefault(); void make(); }}>
      <input className="input" aria-label="View name" placeholder="Name" maxLength={60} autoFocus value={name} onChange={e => setName(e.target.value)} />
      {canShare && <Who {...draft} team={team} onChange={(audience, people) => setDraft({ audience, people })} />}
      <Btn variant="primary" type="submit" disabled={pending || !name.trim()}>Save</Btn>
    </form>
  );

  if (changed) {
    const both = mayUpdate && !naming;
    return (
      <div className={css.actions}>
        {view && <Btn sm variant="ghost" onClick={views.undo}>Undo</Btn>}
        <Popover
          align="end" className={view ? "btn sm primary" : "btn sm"} width={300} label="Save view" button={view ? "Save" : "Save view"}
          title={naming ? "New view" : "Save"}
          open={naming || panel === "save"}
          onOpen={o => { if (!o) { setPanel(null); onNaming(false); } else if (mayUpdate) setPanel("save"); else startNew(); }}
        >
          {both ? (
            <div className={css.who}>
              <button type="button" className={css.opt} disabled={pending} onClick={() => { setPanel(null); void views.saveChanges(); }}>Update {view!.name}{forWhom(view!)}</button>
              <button type="button" className={css.opt} onClick={startNew}>Create a new view instead</button>
            </div>
          ) : form}
        </Popover>
      </div>
    );
  }
  if (!view) return null;
  if (!view.mine) return <div className={css.actions}><Btn sm onClick={() => void copy(view)}>Copy link</Btn></div>;
  return (
    <div className={css.actions}>
      <Popover align="end" className="btn sm" width={300} label={canShare ? "Share" : "This view"} button={canShare ? "Share" : "Delete"} title={canShare ? `Share ${view.name}` : view.name} open={panel === "share"} onOpen={o => setPanel(o ? "share" : null)}>
        {canShare && <Who audience={view.audience} people={view.people} team={team} onChange={(a, p) => void views.share(a, a === "some" ? p : [])} />}
        <div className={css.shareFoot}>
          {canShare && view.audience !== "me" && <Btn variant="primary" onClick={() => void copy(view)}>Copy link</Btn>}
          <Btn variant="ghost" disabled={pending} onClick={async () => {
            setPanel(null);
            if (await confirm({ title: `Delete “${view.name}”?`, body: view.audience === "me" ? "Only the view goes. What it shows stays." : "It goes for everyone it's shared with. What it shows stays.", confirmLabel: "Delete view", destructive: true })) void views.remove();
          }}>Delete view</Btn>
        </div>
      </Popover>
    </div>
  );
}
