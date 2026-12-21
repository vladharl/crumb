"use client";

import { useRef, useState, useTransition } from "react";
import Link from "next/link";
import { Btn, Card, CardHead, Dropdown, Pill } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { useConfirm } from "@/components/confirm";
import { gmailTime } from "@/lib/timefmt";
import { removeSource, saveSource, syncSourceNow, uploadSignals } from "./actions";
import { SOURCE_FORMS } from "./forms";
import s from "./sources.module.css";

type Source = {
  id: string; kind: string; name: string; config: Record<string, string>; status: string; error: string | null;
  failures: number; lastSyncedAt: string | null;
};

const ERROR_TEXT: Record<string, string> = {
  auth: "The source refused the key. Check it and its role, then save again.",
  config: "The settings can't work. Check the ids and the key, then save again.",
  transient: "The source didn't answer. Crumb is retrying.",
};

function SourceForm({ initial, onDone }: { initial?: Source; onDone: () => void }) {
  const toast = useToast();
  const [kind, setKind] = useState(initial?.kind ?? SOURCE_FORMS[0]!.kind);
  const form = SOURCE_FORMS.find(f => f.kind === kind)!;
  const [name, setName] = useState(initial?.name ?? "");
  const [config, setConfig] = useState<Record<string, string>>(initial?.config ?? {});
  const [secret, setSecret] = useState("");
  const [busy, start] = useTransition();
  const save = () => start(async () => {
    const r = await saveSource({ id: initial?.id, kind, name, config, secret });
    if (!r.ok) { toast.show({ message: r.error, tone: "error" }); return; }
    toast.show({ message: initial ? "Source saved." : "Source added. It syncs within 5 minutes." });
    onDone();
  });
  return (
    <div className={s.form}>
      {!initial && (
        <label className={s.field}>
          <span>Source</span>
          <Dropdown value={kind} ariaLabel="Source type" onChange={v => setKind(v as typeof kind)}
            options={SOURCE_FORMS.map(f => ({ value: f.kind, label: f.label, hint: f.blurb }))} />
        </label>
      )}
      <p className="text-xs muted" style={{ margin: 0 }}>{form.help}</p>
      <div className={s.grid}>
        <label className={s.field}>
          <span>Name</span>
          <input className={s.input} value={name} placeholder={form.label} onChange={e => setName(e.target.value)} />
        </label>
        {form.fields.map(f => (
          <label key={f.key} className={s.field}>
            <span>{f.label}</span>
            <input className={s.input} value={config[f.key] ?? ""} placeholder={f.placeholder} onChange={e => setConfig({ ...config, [f.key]: e.target.value })} />
          </label>
        ))}
      </div>
      {form.secretLabel && (
        <label className={s.field}>
          <span>{form.secretLabel}{initial ? " (leave empty to keep the saved one)" : ""}</span>
          <textarea className={s.textarea} value={secret} placeholder={form.secretPlaceholder} spellCheck={false} onChange={e => setSecret(e.target.value)} />
        </label>
      )}
      <div className={s.actions}>
        <Btn sm variant="primary" onClick={save} disabled={busy}>{busy ? "Saving…" : initial ? "Save" : "Add source"}</Btn>
        <Btn sm variant="ghost" onClick={onDone} disabled={busy}>Cancel</Btn>
      </div>
    </div>
  );
}

function SourceRow({ src, canEdit }: { src: Source; canEdit: boolean }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [editing, setEditing] = useState(false);
  const [busy, start] = useTransition();
  const form = SOURCE_FORMS.find(f => f.kind === src.kind);
  const sync = () => start(async () => {
    const r = await syncSourceNow(src.id);
    if (r.ok) toast.show({ message: r.message ?? "Synced." }); else toast.show({ message: r.error, tone: "error" });
  });
  const remove = async () => {
    if (!(await confirm({ title: `Remove ${src.name}?`, body: "Its signals stay. Crumb stops pulling new ones.", confirmLabel: "Remove", destructive: true }))) return;
    start(async () => { const r = await removeSource(src.id); if (!r.ok) toast.show({ message: r.error, tone: "error" }); });
  };
  const err = src.status === "error" || src.failures > 0 ? ERROR_TEXT[src.error ?? ""] ?? "The last sync failed." : null;
  return (
    <div className={s.row}>
      <div className={s.rowHead}>
        <div className={s.rowName}>
          <strong>{src.name}</strong>
          <span className="text-xs muted">{form?.label ?? src.kind}{src.config.appId ? ` · ${src.config.appId}` : src.config.packageName ? ` · ${src.config.packageName}` : ""}</span>
        </div>
        <Pill variant={err ? "rust" : "green"} dot>{err ? (src.status === "error" ? "Needs a fix" : "Retrying") : "Connected"}</Pill>
        {canEdit && !editing && (
          <div className={s.rowActions}>
            <Btn sm variant="ghost" onClick={sync} disabled={busy}>{busy ? "Syncing…" : "Sync now"}</Btn>
            <Btn sm variant="ghost" onClick={() => setEditing(true)} disabled={busy}>Edit</Btn>
            <Btn sm variant="ghost" onClick={remove} disabled={busy}>Remove</Btn>
          </div>
        )}
      </div>
      <div className="text-xs muted">{src.lastSyncedAt ? `Last synced ${gmailTime(new Date(src.lastSyncedAt))}` : "Not synced yet"}</div>
      {err && <div className={s.err}>{err}</div>}
      {editing && <SourceForm initial={src} onDone={() => setEditing(false)} />}
    </div>
  );
}

function Upload() {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, start] = useTransition();
  const send = () => start(async () => {
    if (!file) return;
    const r = await uploadSignals(await file.text());
    if (!r.ok) { toast.show({ message: r.error, tone: "error" }); return; }
    toast.show({ message: r.message ?? "Uploaded." });
    setFile(null);
    if (input.current) input.current.value = "";
  });
  return (
    <div className={s.form}>
      <p className="text-sm" style={{ margin: 0 }}>
        CSV, JSON or NDJSON, up to 10,000 rows. Each row needs a text column. Crumb also reads id, date, rating, channel (beta), language,
        app version, device, OS version, country and account when they are there. Uploading the same file twice adds nothing.
      </p>
      <div className={s.actions}>
        <input ref={input} type="file" accept=".csv,.json,.ndjson,.txt,text/csv,application/json" onChange={e => setFile(e.target.files?.[0] ?? null)} />
        <Btn sm variant="primary" onClick={send} disabled={!file || busy}>{busy ? "Uploading…" : "Upload"}</Btn>
      </div>
      <p className="text-xs muted" style={{ margin: 0 }}>For a nightly job, send the same formats to <span className="mono">POST /api/v1/signals</span> with an <Link href="/settings/api-keys">API key</Link>.</p>
    </div>
  );
}

export function SourcesPanel({ sources, canEdit, allowed }: { sources: Source[]; canEdit: boolean; allowed: boolean }) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="col gap-3">
      <Card>
        <CardHead title="App stores and public posts" after={canEdit && allowed && !adding ? <Btn sm onClick={() => setAdding(true)}>Add source</Btn> : null} />
        <div className="card-body col gap-2">
          <p className="text-sm muted" style={{ margin: 0 }}>
            Reviews, tester notes and public posts. They show up in <Link href="/signals">All feedback</Link>. Crumb pulls each source every 30 minutes.
            TestFlight feedback counts as beta, so it stays out of released-app numbers unless you ask for it.
          </p>
          {!allowed && <p className="text-sm" style={{ margin: 0 }}>These sources need a plan with integrations. Uploads still work.</p>}
          {adding && <SourceForm onDone={() => setAdding(false)} />}
          {sources.length === 0 && !adding && <p className="text-sm muted" style={{ margin: 0 }}>No sources yet.</p>}
        </div>
        {sources.length > 0 && <div className={s.list}>{sources.map(src => <SourceRow key={src.id} src={src} canEdit={canEdit} />)}</div>}
      </Card>
      {canEdit && (
        <Card>
          <CardHead title="Upload a file" />
          <div className="card-body"><Upload /></div>
        </Card>
      )}
    </div>
  );
}
