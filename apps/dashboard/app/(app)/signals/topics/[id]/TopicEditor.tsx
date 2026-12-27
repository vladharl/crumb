"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Dropdown, Ic } from "@crumb/ui";
import { ActionMenu } from "@/components/ActionMenu";
import { Dialog } from "@/components/Dialog";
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
  const target = others.find(o => o.id === into);
  const shut = () => { if (!busy) setMode(null); };

  return (
    <>
      {topic.status === "emerging" && <Btn sm variant="primary" disabled={busy} onClick={() => run({ kind: "confirm" }, "Kept. It is a regular topic now.")}>Keep this topic</Btn>}
      <ActionMenu label="Change this topic" icon={<Ic.more style={{ width: 14, height: 14 }} />} disabled={busy} actions={[
        { label: "Rename", onPick: () => setMode("rename") },
        ...(topic.hasChildren ? [] : [{ label: "Move", onPick: () => setMode("move") }]),
        { label: "Merge", onPick: () => setMode("merge"), disabled: others.length === 0 },
        { label: "Retire", onPick: () => void retire() },
      ]} />
      {mode === "rename" && (
        <Dialog label="Rename topic" onClose={shut} className="sheet" style={{ padding: 20 }}>
          <form className="col gap-3" onSubmit={e => { e.preventDefault(); if (name.trim()) run({ kind: "rename", name, description: description || null }, "Saved."); }}>
            <h3 className="serif" style={{ margin: 0, fontSize: 18 }}>Rename topic</h3>
            <label className={s.field}>Name<input className={s.input} value={name} maxLength={80} autoFocus onChange={e => setName(e.target.value)} /></label>
            <label className={s.field}>What belongs here<input className={s.input} value={description} maxLength={300} onChange={e => setDescription(e.target.value)} /></label>
            <div className={s.actions} style={{ justifyContent: "flex-end" }}>
              <Btn sm type="button" onClick={shut} disabled={busy}>Cancel</Btn>
              <Btn sm variant="primary" type="submit" disabled={busy || !name.trim()}>Save</Btn>
            </div>
          </form>
        </Dialog>
      )}
      {mode === "move" && (
        <Dialog label={`Move ${topic.name}`} onClose={shut} className="sheet" style={{ padding: 20 }}>
          <div className="col gap-3">
            <h3 className="serif" style={{ margin: 0, fontSize: 18 }}>Move {topic.name}</h3>
            <div className={s.field}>Inside
              <Dropdown ariaLabel="Inside" value={parent} onChange={setParent} searchable={parents.length > 8} buttonStyle={{ width: "100%" }}
                options={[{ value: "", label: "Top level" }, ...parents.map(p => ({ value: p.id, label: p.name }))]} />
            </div>
            <div className={s.actions} style={{ justifyContent: "flex-end" }}>
              <Btn sm onClick={shut} disabled={busy}>Cancel</Btn>
              <Btn sm variant="primary" disabled={busy || parent === (topic.parentId ?? "")} onClick={() => run({ kind: "move", parentId: parent || null }, "Moved.")}>Move</Btn>
            </div>
          </div>
        </Dialog>
      )}
      {mode === "merge" && (
        <Dialog label={`Merge ${topic.name}`} onClose={shut} className="sheet" style={{ padding: 20 }}>
          <div className="col gap-3">
            <h3 className="serif" style={{ margin: 0, fontSize: 18 }}>Merge {topic.name}</h3>
            <p className="text-sm muted" style={{ margin: 0 }}>All its feedback moves over, and this topic goes away.</p>
            <div className={s.field}>Into
              <Dropdown ariaLabel="Merge into" placeholder="Pick a topic…" value={into} onChange={setInto} searchable={others.length > 8} buttonStyle={{ width: "100%" }}
                options={others.map(o => ({ value: o.id, label: o.name }))} />
            </div>
            <div className={s.actions} style={{ justifyContent: "flex-end" }}>
              <Btn sm onClick={shut} disabled={busy}>Cancel</Btn>
              <Btn sm variant="primary" disabled={busy || !target} onClick={() => target && run({ kind: "merge", intoId: into }, `Merged into ${target.name}.`)}>Merge</Btn>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
