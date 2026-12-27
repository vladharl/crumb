"use client";

import { useState } from "react";
import { attempt, useTransition } from "@/lib/use-save";
import { Btn, Pill, Switch } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { useConfirm } from "@/components/confirm";
import { LocalDate } from "@/components/LocalDate";
import { AlertEditor, type EditorAlert } from "./AlertEditor";
import { deleteAlert, setAlertEnabled } from "./actions";
import s from "./alerts.module.css";

type Opt = { value: string; label: string };
export type RuleRow = EditorAlert & { enabled: boolean; describe: string; sendTo: string; lastFired: string | null };
type EditorProps = { topics: Opt[]; kinds: Opt[]; platforms: Opt[]; members: Opt[]; channels: Opt[] | null; me: string; hasTopics: boolean };

function Row({ r, canEdit, editor }: { r: RuleRow; canEdit: boolean; editor: EditorProps }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [editing, setEditing] = useState(false);
  const [on, setOn] = useState(r.enabled);
  const [busy, start] = useTransition();
  if (editing) return <div className={s.rule}><AlertEditor initial={r} {...editor} onDone={() => setEditing(false)} /></div>;
  const toggle = () => { const next = !on; setOn(next); start(async () => { const x = await attempt(setAlertEnabled(r.id, next)); if (!x.ok) { setOn(!next); toast.show({ message: x.error, tone: "error" }); } }); };
  const remove = async () => {
    if (!(await confirm({ title: `Delete ${r.name}?`, body: "Past alerts stay in the list below.", confirmLabel: "Delete", destructive: true }))) return;
    start(async () => { const x = await deleteAlert(r.id); if (!x.ok) toast.show({ message: x.error, tone: "error" }); });
  };
  return (
    <div className={s.rule}>
      <div className={s.ruleMain}>
        <div className={s.ruleName}>{r.name}{!on && <> <Pill>Off</Pill></>}</div>
        <div className="text-sm">{r.describe}</div>
        <div className="text-xs muted">{r.sendTo}{r.lastFired ? <> · Last sent <LocalDate at={r.lastFired} time="today" /></> : " · Not sent yet"}</div>
      </div>
      {canEdit && (
        <div className={s.ruleActions}>
          <Switch on={on} label={on ? `Turn off ${r.name}` : `Turn on ${r.name}`} onClick={toggle} disabled={busy} />
          <Btn sm variant="ghost" disabled={busy} onClick={() => setEditing(true)}>Edit</Btn>
          <Btn sm variant="ghost" disabled={busy} onClick={remove}>Delete</Btn>
        </div>
      )}
    </div>
  );
}

export function AlertRules({ rules, canEdit, editor }: { rules: RuleRow[]; canEdit: boolean; editor: EditorProps }) {
  return <div className={s.rules}>{rules.map(r => <Row key={r.id} r={r} canEdit={canEdit} editor={editor} />)}</div>;
}

export function NewAlert(editor: EditorProps) {
  const [open, setOpen] = useState(false);
  if (!open) return <Btn sm variant="primary" onClick={() => setOpen(true)}>New alert</Btn>;
  return <div className={`card ${s.newCard}`}><AlertEditor initial={null} {...editor} onDone={() => setOpen(false)} /></div>;
}
