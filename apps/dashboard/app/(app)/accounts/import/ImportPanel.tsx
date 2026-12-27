"use client";

import { useRef, useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Ic, Switch } from "@crumb/ui";
import type { AttrResult } from "@/lib/account-attributes-db";
import { runAttributeImport } from "./actions";
import { errorMessage } from "@/lib/action-error";

/**
 * Paste or pick a file, preview what changes, then apply. Nothing is written
 * until Apply; editing the text drops the preview so it can't go stale.
 */
export function ImportPanel({ columns, canEdit, addNew = false }: { columns: string[]; canEdit: boolean; addNew?: boolean }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [create, setCreate] = useState(addNew);
  const [result, setResult] = useState<AttrResult | null>(null);
  const [done, setDone] = useState<AttrResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);

  function run(apply: boolean) {
    setError(null);
    start(async () => {
      try {
        const r = await runAttributeImport(text, { create, apply });
        if (!r.ok) { setError("error" in r && r.error ? r.error : "That didn't work."); setResult(null); return; }
        const res = r as AttrResult;
        if (apply) { setDone(res); setResult(null); setText(""); router.refresh(); } else { setResult(res); setDone(null); }
      } catch (e) { setError(errorMessage(e instanceof Error ? e.message : null)); }
    });
  }

  const changing = result ? result.created + result.updated : 0;
  return (
    <div className="col" style={{ gap: 12 }}>
      <p className="text-sm muted" style={{ margin: 0 }}>
        {addNew
          ? <>A CSV file with two columns: <code>name</code> for the company and <code>arr</code> for what it pays a year.</>
          : <>CSV with a header row, a JSON array, or one JSON object per line. Columns: {columns.map((c, i) => <span key={c}>{i ? ", " : ""}<code>{c}</code></span>)}. Match by <code>name</code>, <code>id</code> or <code>crm_id</code>. A blank cell clears the field.</>}
      </p>
      <textarea
        className="input"
        aria-label="Customer data"
        rows={addNew ? 4 : 8}
        spellCheck={false}
        style={{ fontFamily: "var(--mono, ui-monospace, monospace)", fontSize: 12 }}
        placeholder={`${columns.join(",")}\nAcme Co,48000${addNew ? "" : ",…"}`}
        value={text}
        disabled={!canEdit || pending}
        onChange={(e) => { setText(e.target.value); setResult(null); setDone(null); }}
      />
      <input ref={fileRef} type="file" accept=".csv,.json,.ndjson,.jsonl,text/csv,application/json" hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          setText(await f.text()); setResult(null); setDone(null);
        }} />
      <div className="row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <Btn sm variant="ghost" disabled={!canEdit || pending} onClick={() => fileRef.current?.click()} icon={<Ic.doc style={{ width: 11, height: 11 }} />}>Choose file</Btn>
        <label className="row text-sm" style={{ gap: 8, alignItems: "center" }}>
          <Switch on={create} disabled={!canEdit || pending} onClick={() => { setCreate(!create); setResult(null); }} />
          Add customers for new names
        </label>
        <span style={{ flex: 1 }} />
        <Btn sm variant={result ? "ghost" : "primary"} disabled={!canEdit || pending || !text.trim()} onClick={() => run(false)}>
          {pending && !result ? "Checking…" : "Preview"}
        </Btn>
        {result && (
          <Btn sm variant="primary" disabled={pending || changing === 0} onClick={() => run(true)}>
            {pending ? "Applying…" : changing === 0 ? "Nothing to change" : `Apply to ${changing} customer${changing === 1 ? "" : "s"}`}
          </Btn>
        )}
      </div>
      {!canEdit && <p className="text-sm muted" style={{ margin: 0 }}>An admin or PM can import customer data.</p>}
      {error && <p className="text-sm" role="alert" style={{ margin: 0, color: "var(--danger, #b42318)" }}>{error}</p>}
      {done && (
        <p className="text-sm" role="status" style={{ margin: 0 }}>
          <Ic.check style={{ width: 12, height: 12 }} /> Updated {done.updated}, added {done.created}{done.failed ? `, skipped ${done.failed} with errors` : ""}.
        </p>
      )}
      {result && <Preview r={result} />}
    </div>
  );
}

function Preview({ r }: { r: AttrResult }) {
  const cell = { padding: "8px 10px", borderTop: "1px solid var(--line, #e7e6e1)", verticalAlign: "top" as const, textAlign: "left" as const };
  return (
    <div className="col" style={{ gap: 10 }}>
      <p className="text-sm" style={{ margin: 0 }}>
        <b>{r.updated}</b> to update, <b>{r.created}</b> to add, {r.unchanged} unchanged{r.failed ? <>, <b>{r.failed}</b> with errors</> : null}.
        {r.ignored.length > 0 && <> No field matches {r.ignored.map((k, i) => <span key={k}>{i ? ", " : ""}<code>{k}</code></span>)}, so those columns are skipped.</>}
      </p>
      {r.changes.length > 0 && (
        <table className="text-sm" style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr className="eyebrow"><th style={cell}>Row</th><th style={cell}>Customer</th><th style={cell}>Changes</th></tr>
          </thead>
          <tbody>
            {r.changes.map((c) => (
              <tr key={c.line}>
                <td style={{ ...cell, width: 48 }} className="muted">{c.line}</td>
                <td style={{ ...cell, width: "30%" }}>{c.account}{c.isNew && <span className="muted"> (new)</span>}</td>
                <td style={cell}>
                  {c.changes.length === 0 ? <span className="muted">No values</span> : c.changes.map((x) => (
                    <div key={x.field}>
                      <span className="muted">{x.field}:</span> {x.from ? <s className="muted">{x.from}</s> : null}{x.from ? " → " : ""}{x.to || <span className="muted">cleared</span>}
                    </div>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {r.errors.length > 0 && (
        <div className="col" style={{ gap: 4 }}>
          {r.errors.map((e) => (
            <div key={e.line} className="text-sm"><span className="muted">Row {e.line}:</span> {e.error}</div>
          ))}
        </div>
      )}
    </div>
  );
}
