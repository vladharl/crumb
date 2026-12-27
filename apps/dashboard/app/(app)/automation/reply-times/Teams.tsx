"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Card, Dropdown } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { useConfirm } from "@/components/confirm";
import type { Opt } from "@/lib/flow/sentence";
import { setReplyTarget } from "../../insights/actions";
import { deleteQueue, saveQueue } from "../actions";
import s from "../automation.module.css";

type Team = { id: string; name: string; hours: number | null; ownerId: string | null };

const NONE = "__none";
const HOURS = [1, 2, 4, 8, 24, 48, 72, 120, 168];
// The team-wide target takes these only (insights/actions.ts).
const USUAL = [1, 4, 8, 24, 48, 72];

const inWords = (h: number) => h >= 24 && h % 24 === 0 ? `${h / 24} ${h === 24 ? "day" : "days"}` : `${h} ${h === 1 ? "hour" : "hours"}`;
const hourOptions = (list: number[], now: number | null): Opt[] =>
  [...new Set([...list, ...(now ? [now] : [])])].sort((a, b) => a - b).map(h => ({ value: String(h), label: inWords(h) }));

/** Teams with how soon they answer and who gets the reminder. Each pick saves. */
export function Teams({ canEdit, usual, people, teams }: { canEdit: boolean; usual: number; people: Opt[]; teams: Team[] }) {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, start] = useTransition();
  const [name, setName] = useState("");
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, ok: string, after?: () => void) => start(async () => {
    const r = await fn();
    toast.show(r.ok ? { message: ok } : { message: r.error ?? "That didn't save. Try again.", tone: "error" });
    if (r.ok) { after?.(); router.refresh(); }
  });
  const save = (t: Team) => run(() => saveQueue(t), "Saved");

  return (
    <Card>
      <div className={`${s.team} ${s.teamHead}`} aria-hidden="true"><span>Team</span><span>Answer within</span><span>Gets the reminder</span><span /></div>
      {teams.map(t => (
        <div key={t.id} className={s.team} role="group" aria-label={t.name}>
          <TeamName key={t.name} team={t} canEdit={canEdit} busy={busy} onSave={v => save({ ...t, name: v })} />
          <Dropdown ariaLabel="Answer within" value={t.hours ? String(t.hours) : NONE} disabled={!canEdit || busy}
            onChange={v => save({ ...t, hours: v === NONE ? null : Number(v) })}
            options={[{ value: NONE, label: `Usual (${inWords(usual)})` }, ...hourOptions(HOURS, t.hours)]} />
          <Dropdown ariaLabel="Gets the reminder" value={t.ownerId ?? NONE} disabled={!canEdit || busy} searchable={people.length > 8}
            onChange={v => save({ ...t, ownerId: v === NONE ? null : v })}
            options={[{ value: NONE, label: "Only who has it" }, ...people]} />
          {canEdit ? (
            <Btn sm variant="ghost" disabled={busy} onClick={async () => {
              if (await confirm({ title: `Delete ${t.name}?`, body: "Its requests stay in the inbox without a team, and their reminders stop.", confirmLabel: "Delete", destructive: true })) {
                run(() => deleteQueue(t.id), "Team deleted");
              }
            }}>Delete</Btn>
          ) : <span />}
        </div>
      ))}
      <div className={s.team} role="group" aria-label="Usual">
        <span className="text-sm muted">Usual</span>
        <Dropdown ariaLabel="Answer within" value={String(usual)} disabled={!canEdit || busy}
          onChange={v => run(() => setReplyTarget(Number(v)), "Saved")} options={hourOptions(USUAL, usual)} />
        <span /><span />
      </div>
      {canEdit && (
        <form className={s.team} onSubmit={e => { e.preventDefault(); if (name.trim()) run(() => saveQueue({ name, hours: null, ownerId: null }), "Team added", () => setName("")); }}>
          <input className="input" aria-label="New team" placeholder="New team" value={name} maxLength={60} onChange={e => setName(e.target.value)} />
          <span /><span />
          <Btn sm type="submit" disabled={busy || !name.trim()}>Add team</Btn>
        </form>
      )}
    </Card>
  );
}

function TeamName({ team, canEdit, busy, onSave }: { team: Team; canEdit: boolean; busy: boolean; onSave: (name: string) => void }) {
  const [v, setV] = useState(team.name);
  if (!canEdit) return <span className="fw-med">{team.name}</span>;
  const commit = () => { const n = v.trim(); if (!n) setV(team.name); else if (n !== team.name) onSave(n); };
  return (
    <input className="input fw-med" aria-label="Team name" value={v} maxLength={60} readOnly={busy}
      onChange={e => setV(e.target.value)} onBlur={commit}
      onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setV(team.name); }} />
  );
}
