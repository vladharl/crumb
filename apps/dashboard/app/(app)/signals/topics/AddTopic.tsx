"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Dropdown } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { addTopic } from "./actions";
import s from "./topics.module.css";

const TOP = "";

/** A topic a teammate names. Crumb places matching signals in it from then on. */
export function AddTopic({ parents }: { parents: Array<{ id: string; name: string }> }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [parent, setParent] = useState(TOP);
  const [busy, start] = useTransition();
  if (!open) return <Btn sm variant="primary" onClick={() => setOpen(true)}>Add topic</Btn>;
  const save = () => start(async () => {
    const r = await addTopic({ name, description, parentId: parent || null });
    if (!r.ok) { toast.show({ message: r.error, tone: "error" }); return; }
    toast.show({ message: `Added ${name.trim()}. New feedback that matches goes in it.` });
    setOpen(false); setName(""); setDescription(""); setParent(TOP);
    if (r.id) router.push(`/signals/topics/${r.id}`);
  });
  return (
    <div className={`card ${s.form}`} style={{ width: "100%" }}>
      <div className={s.grid}>
        <label className={s.field}>Name
          <input className={s.input} value={name} maxLength={80} autoFocus onChange={e => setName(e.target.value)} placeholder="Login and sign-in" />
        </label>
        <div className={s.field}>Inside
          <Dropdown size="sm" ariaLabel="Inside" value={parent} onChange={setParent} searchable={parents.length > 8}
            options={[{ value: TOP, label: "Top level" }, ...parents.map(p => ({ value: p.id, label: p.name }))]} />
        </div>
      </div>
      <label className={s.field}>What belongs here
        <input className={s.input} value={description} maxLength={300} onChange={e => setDescription(e.target.value)} placeholder="Can't sign in, codes that never arrive, logged out at random" />
      </label>
      <div className={s.actions}>
        <Btn sm variant="primary" onClick={save} disabled={busy || !name.trim()}>{busy ? "Adding…" : "Add topic"}</Btn>
        <Btn sm variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Cancel</Btn>
      </div>
    </div>
  );
}
