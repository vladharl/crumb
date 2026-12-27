"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Dropdown } from "@crumb/ui";
import { importProductboard, previewProductboard, type ImportResult, type PreviewResult } from "./productboard-actions";
import { importIdeas, previewIdeas } from "./ideas-actions";

// Import from another product tool: pick the tool, paste its key, see what
// would come over, then import. Keys live in this form only: they are sent
// with each call and never saved. Experience Cloud uses the Salesforce
// connection, so it asks for nothing.
type Tool = "productboard" | "aha" | "canny" | "experience_cloud";
const TOOLS: Array<{ value: Tool; label: string }> = [
  { value: "productboard", label: "Productboard" },
  { value: "aha", label: "Aha! Ideas" },
  { value: "canny", label: "Canny" },
  { value: "experience_cloud", label: "Salesforce Experience Cloud" },
];
const KEY: Record<Tool, { label: string; hint: string } | null> = {
  productboard: { label: "Productboard API token", hint: "Productboard: Workspace Settings, Integrations, Public APIs" },
  aha: { label: "Aha! API key", hint: "Aha!: Settings, Personal, Developer, API keys" },
  canny: { label: "Canny secret API key", hint: "Canny: Settings, API" },
  experience_cloud: null,
};
const WHAT: Record<Tool, string> = {
  productboard: "Notes become requests under their company. Features become roadmap items. Products and components become product areas.",
  aha: "Ideas become roadmap items. The person who posted and each voter become requests under their organization. Categories become product areas.",
  canny: "Posts become roadmap items. The author and each voter become requests under their company. Boards and categories become product areas.",
  experience_cloud: "Ideas from your Salesforce connection become roadmap items. The author and each up-voter become requests under their account.",
};

const n = (k: number, word: string) => `${k} ${word}${k === 1 ? "" : "s"}`;

export function ToolImport({ onClose }: { onClose?: () => void }) {
  const router = useRouter();
  const [tool, setTool] = useState<Tool>("productboard");
  const [key, setKey] = useState("");
  const [subdomain, setSubdomain] = useState("");
  const [preview, setPreview] = useState<Extract<PreviewResult, { ok: true }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const [step, setStep] = useState<"preview" | "import" | null>(null);
  const label = TOOLS.find(t => t.value === tool)!.label;
  const keyField = KEY[tool];

  const run = {
    preview: (): Promise<PreviewResult> => (tool === "productboard" ? previewProductboard(key) : previewIdeas(tool, { key, subdomain })),
    import: (): Promise<ImportResult> => (tool === "productboard" ? importProductboard(key) : importIdeas(tool, { key, subdomain })),
  };

  function reset() { setPreview(null); setError(null); setDone(null); }
  function runPreview() {
    reset(); setStep("preview");
    start(async () => {
      const r = await run.preview().finally(() => setStep(null));
      if (r.ok) setPreview(r); else setError(r.error);
    });
  }
  function runImport() {
    setError(null); setStep("import");
    start(async () => {
      const r = await run.import().finally(() => setStep(null));
      if (!r.ok) { setError(r.error); return; }
      setPreview(null); setKey("");
      setDone(`Imported ${n(r.created, "request")}, ${n(r.initiatives, "new roadmap item")}, ${n(r.areas, "new product area")} and ${n(r.accountsCreated, "new customer")}.${r.skipped ? ` Skipped ${r.skipped}.` : ""} Nobody was emailed.`);
      router.refresh();
    });
  }

  const ready = tool === "experience_cloud" || (!!key.trim() && (tool !== "aha" || !!subdomain.trim()));
  const c = preview?.counts;
  return (
    <section className="col gap-3" aria-label="Import from a tool" style={{ border: "var(--border)", borderRadius: "var(--r-sm)", padding: 14 }}>
      <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
        <span className="text-sm" style={{ fontWeight: 500 }}>Import from</span>
        <Dropdown ariaLabel="Import from" value={tool} options={TOOLS} disabled={busy}
          onChange={v => { setTool(v as Tool); setKey(""); setSubdomain(""); reset(); }} />
      </div>
      <span className="text-xs muted">{WHAT[tool]} Running it again adds only what is new.</span>
      {tool === "aha" && (
        <div className="col gap-1">
          <label className="eyebrow" htmlFor="imp-sub">Aha! subdomain</label>
          <div className="row gap-1 center">
            <input id="imp-sub" className="input" autoComplete="off" value={subdomain} placeholder="yourcompany" style={{ maxWidth: 220 }}
              onChange={e => { setSubdomain(e.target.value); setPreview(null); }} />
            <span className="text-sm muted">.aha.io</span>
          </div>
        </div>
      )}
      {keyField && (
        <div className="col gap-1">
          <label className="eyebrow" htmlFor="imp-key">{keyField.label}</label>
          <input id="imp-key" className="input" type="password" autoComplete="off" value={key} placeholder={`From ${keyField.hint}`}
            onChange={e => { setKey(e.target.value); setPreview(null); }} />
          <span className="text-xs muted">Used for this import only. Crumb doesn&apos;t keep it.</span>
        </div>
      )}
      {c && (
        <div className="col gap-2" role="status">
          <span className="text-sm">
            {c.newRequests === c.requests ? n(c.requests, "request") : `${c.newRequests} new of ${n(c.requests, "request")}`} from {n(c.accounts, "account")},{" "}
            {n(c.initiatives, "initiative")}, {n(c.areas, "product area")}.{c.skipped ? ` Left out ${c.skipped} archived or empty.` : ""}
          </span>
          {preview!.sample.length > 0 && (
            <ul className="text-xs muted" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.6 }}>
              {preview!.sample.map((s, i) => (
                <li key={i}>{s.title} · {s.company}{s.initiative && s.initiative !== s.title ? ` · ${s.initiative}` : ""}</li>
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
          : <Btn variant="primary" sm onClick={runPreview} disabled={busy || !ready} aria-busy={step === "preview" || undefined}>
              {step === "preview" ? `Reading ${label}…` : "Preview"}
            </Btn>}
        {onClose && <Btn sm onClick={onClose} disabled={busy}>Close</Btn>}
      </div>
    </section>
  );
}
