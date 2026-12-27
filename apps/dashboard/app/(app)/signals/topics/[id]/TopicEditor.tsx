"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Dropdown } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { useConfirm } from "@/components/confirm";
import { useLeaveGone } from "@/components/fresh";
import { changeTopic } from "../actions";
import s from "../topics.module.css";

type T = { id: string; name: string; description: string | null; parentId: string | null; status: string; hasChildren: boolean };
type Opt = { id: string; name: string };

/** Rename, move, merge, retire, or confirm a topic Crumb found. Each change is a new taxonomy version. */
export function TopicEditor({ topic, parents, others }: { topic: T; parents: Opt[]; others: Opt[] }) {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const leaveGone = useLeaveGone();
  const [mode, setMode] = useState<null | "rename" | "move" | "merge">(null);
  const [name, setName] = useState(topic.name);
  const [description, setDescription] = useState(topic.description ?? "");
  const [parent, setParent] = useState(topic.parentId ?? "");
  const [into, setInto] = useState("");
  const [busy, start] = useTransition();

  const run = (edit: Parameters<typeof changeTopic>[1], ok: string) => start(async () => {
    const r = await changeTopic(topic.id, edit);
    if (!r.ok) { toast.show({ message: r.error, tone: "error" }); return; }
    toast.show({ message: ok });
    setMode(null);
    // This topic is gone: replace, so Back doesn't lead to it.
    if (edit.kind === "merge") { router.replace(`/signals/topics/${r.id}`); router.refresh(); }
  });
  const retire = async () => {
    if (!(await confirm({ title: `Retire ${topic.name}?`, body: "Its feedback goes back to no topic, and Crumb stops putting new ones in it. The change log keeps the old tree.", confirmLabel: "Retire", destructive: true }))) return;
    await leaveGone("/signals/topics", async () => {
      const r = await changeTopic(topic.id, { kind: "retire" }).catch(() => ({ ok: false as const, error: "Couldn't retire it. Try again." }));
      toast.show(r.ok ? { message: `Retired ${topic.name}.` } : { message: r.error, tone: "error" });
      return r.ok;
    });
  };
  const merge = async () => {
    const target = others.find(o => o.id === into);
    if (!target) return;
    if (!(await confirm({ title: `Merge ${topic.name} into ${target.name}?`, body: "All its feedback moves over, and this topic goes away.", confirmLabel: "Merge" }))) return;
    run({ kind: "merge", intoId: into }, `Merged into ${target.name}.`);
  };

  return (
    <div className={s.form}>
      <div className={s.actions}>
        {topic.status === "emerging" && <Btn sm variant="primary" disabled={busy} onClick={() => run({ kind: "confirm" }, "Kept. It is a regular topic now.")}>Keep this topic</Btn>}
        <Btn sm variant="ghost" disabled={busy} onClick={() => setMode(mode === "rename" ? null : "rename")}>Rename</Btn>
        {!topic.hasChildren && <Btn sm variant="ghost" disabled={busy} onClick={() => setMode(mode === "move" ? null : "move")}>Move</Btn>}
        <Btn sm variant="ghost" disabled={busy || others.length === 0} onClick={() => setMode(mode === "merge" ? null : "merge")}>Merge</Btn>
        <Btn sm variant="ghost" disabled={busy} onClick={retire}>Retire</Btn>
      </div>
      {mode === "rename" && (
        <>
          <div className={s.grid}>
            <label className={s.field}>Name<input className={s.input} value={name} maxLength={80} autoFocus onChange={e => setName(e.target.value)} /></label>
            <label className={s.field}>What belongs here<input className={s.input} value={description} maxLength={300} onChange={e => setDescription(e.target.value)} /></label>
          </div>
          <div className={s.actions}><Btn sm variant="primary" disabled={busy || !name.trim()} onClick={() => run({ kind: "rename", name, description: description || null }, "Saved.")}>Save</Btn></div>
        </>
      )}
      {mode === "move" && (
        <div className={s.actions}>
          <Dropdown size="sm" ariaLabel="Inside" value={parent} onChange={setParent} searchable={parents.length > 8}
            options={[{ value: "", label: "Top level" }, ...parents.map(p => ({ value: p.id, label: p.name }))]} buttonStyle={{ width: "auto", minWidth: 200 }} />
          <Btn sm variant="primary" disabled={busy || parent === (topic.parentId ?? "")} onClick={() => run({ kind: "move", parentId: parent || null }, "Moved.")}>Move</Btn>
        </div>
      )}
      {mode === "merge" && (
        <div className={s.actions}>
          <Dropdown size="sm" ariaLabel="Merge into" placeholder="Merge into…" value={into} onChange={setInto} searchable={others.length > 8}
            options={others.map(o => ({ value: o.id, label: o.name }))} buttonStyle={{ width: "auto", minWidth: 220 }} />
          <Btn sm variant="primary" disabled={busy || !into} onClick={merge}>Merge</Btn>
        </div>
      )}
    </div>
  );
}
