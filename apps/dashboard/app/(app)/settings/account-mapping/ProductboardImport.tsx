"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Btn } from "@crumb/ui";
import { importProductboard, previewProductboard, type PreviewResult } from "./productboard-actions";

// Paste a Productboard API token, see what would come over, then import. The
// token lives in this form only: it is sent with each call and never saved.
const n = (k: number, word: string) => `${k} ${word}${k === 1 ? "" : "s"}`;

export function ProductboardImport({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [preview, setPreview] = useState<Extract<PreviewResult, { ok: true }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const [step, setStep] = useState<"preview" | "import" | null>(null);

  function runPreview() {
    setError(null); setDone(null); setPreview(null); setStep("preview");
    start(async () => {
      const r = await previewProductboard(token).finally(() => setStep(null));
      if (r.ok) setPreview(r); else setError(r.error);
    });
  }
  function runImport() {
    setError(null); setStep("import");
    start(async () => {
      const r = await importProductboard(token).finally(() => setStep(null));
      if (!r.ok) { setError(r.error); return; }
      setPreview(null); setToken("");
      setDone(`Imported ${n(r.created, "request")}, ${n(r.initiatives, "new initiative")}, ${n(r.areas, "new product area")} and ${n(r.accountsCreated, "new account")}.${r.skipped ? ` Skipped ${r.skipped}.` : ""} Nobody was emailed.`);
      router.refresh();
    });
  }

  const c = preview?.counts;
  return (
    <section className="col gap-3" aria-label="Import from Productboard" style={{ border: "var(--border)", borderRadius: "var(--r-sm)", padding: 14 }}>
      <div className="col" style={{ gap: 2 }}>
        <span className="text-sm" style={{ fontWeight: 500 }}>Import from Productboard</span>
        <span className="text-xs muted">
          Notes become requests under their company, features become initiatives, and products and components become product areas.
          Running it again adds only new notes.
        </span>
      </div>
      <div className="col gap-1">
        <label className="eyebrow" htmlFor="pb-token">Productboard API token</label>
        <input
          id="pb-token"
          className="input"
          type="password"
          autoComplete="off"
          value={token}
          placeholder="From Productboard: Workspace Settings, Integrations, Public APIs"
          onChange={e => { setToken(e.target.value); setPreview(null); }}
        />
        <span className="text-xs muted">Used for this import only. Crumb doesn&apos;t keep it.</span>
      </div>
      {c && (
        <div className="col gap-2" role="status">
          <span className="text-sm">
            {c.newRequests === c.requests ? `${c.requests} requests` : `${c.newRequests} new of ${c.requests} requests`} from {c.accounts} accounts,{" "}
            {c.initiatives} initiatives, {c.areas} product areas.{c.skipped ? ` Left out ${c.skipped} archived or empty ${c.skipped === 1 ? "note" : "notes"}.` : ""}
          </span>
          {preview!.sample.length > 0 && (
            <ul className="text-xs muted" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.6 }}>
              {preview!.sample.map((s, i) => (
                <li key={i}>{s.title} · {s.company}{s.initiative ? ` · ${s.initiative}` : ""}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {error && <span className="text-xs" style={{ color: "var(--err-text)" }}>{error}</span>}
      {done && <span className="text-xs muted" role="status">{done}</span>}
      <div className="row gap-2">
        {c
          ? <Btn variant="primary" sm onClick={runImport} disabled={busy || c.newRequests === 0} aria-busy={step === "import" || undefined}>
              {step === "import" ? "Importing…" : c.newRequests === 0 ? "Nothing new to import" : `Import ${n(c.newRequests, "request")}`}
            </Btn>
          : <Btn variant="primary" sm onClick={runPreview} disabled={busy || !token.trim()} aria-busy={step === "preview" || undefined}>
              {step === "preview" ? "Reading Productboard…" : "Preview"}
            </Btn>}
        <Btn sm onClick={onClose} disabled={busy}>Close</Btn>
      </div>
    </section>
  );
}
