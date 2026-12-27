"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { Btn, Card, CardHead } from "@crumb/ui";
import { errorMessage } from "@/lib/action-error";
import { CopySnippetButton } from "../install/CopySnippetButton";
import { checkCustomDomain, removeCustomDomain, saveCustomDomain } from "./domain-actions";

type Rec = { type: "CNAME" | "TXT"; name: string; value: string; ok?: boolean };

// The public pages on the workspace's own hostname (lib/custom-domain).
export function DomainCard({ isAdmin, domain, status, records, error: checkError, checkedAt, pagesOn }: {
  isAdmin: boolean;
  domain: string | null;
  status: "pending" | "active" | null;
  records: Rec[];
  error: string | null;
  checkedAt: string | null;
  pagesOn: boolean;
}) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const run = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>) => {
    if (pending) return;
    setError(null);
    start(async () => {
      const r = await fn();
      if (!r.ok) setError(errorMessage(r.error));
      else setDraft("");
    });
  };

  return (
    <Card>
      <CardHead title="Custom domain" />
      <div className="card-body col gap-4">
        {!domain ? (
          <form className="row gap-2" style={{ flexWrap: "wrap" }} onSubmit={e => { e.preventDefault(); run(() => saveCustomDomain(draft)); }}>
            <input className="input grow" style={{ minWidth: 200 }} placeholder="feedback.example.com" aria-label="Domain"
              value={draft} onChange={e => setDraft(e.target.value)} disabled={!isAdmin || pending} autoCapitalize="none" spellCheck={false} />
            <Btn type="submit" variant="primary" disabled={!isAdmin || pending || !draft.trim()}>Add domain</Btn>
          </form>
        ) : (
          <div className="col gap-3">
            <div className="row gap-3 center" style={{ flexWrap: "wrap" }}>
              <a href={`https://${domain}`} target="_blank" rel="noreferrer" className="mono text-sm grow truncate" style={{ color: "var(--text)" }}>{domain}</a>
              <span className={`pill ${status === "active" ? "green" : "amber"}`}>
                {status === "active" ? "Live" : "Waiting for DNS"}
              </span>
            </div>
            {status !== "active" && (
              <div className="col gap-2">
                <p className="text-sm note">Add these records where you manage DNS for {domain}.</p>
                <div className="col gap-2" role="table" aria-label="DNS records">
                  {records.map(r => (
                    <div key={`${r.type}${r.name}`} role="row" className="row gap-3 center" style={{ flexWrap: "wrap" }}>
                      <span role="cell" className="eyebrow" style={{ width: 52, flexShrink: 0 }}>{r.type}</span>
                      <span role="cell" className="mono text-xs truncate" style={{ flex: "1 1 160px", minWidth: 0 }}>{r.name}</span>
                      <span role="cell" className="mono text-xs truncate" style={{ flex: "2 1 200px", minWidth: 0 }}>{r.value}</span>
                      <span role="cell" className="text-xs" style={{ width: 56, color: r.ok ? "var(--text)" : "var(--mute)" }}>{r.ok ? "Found" : "Not yet"}</span>
                      <CopySnippetButton snippet={r.value} label={`Copy the ${r.type} value`} />
                    </div>
                  ))}
                </div>
                {checkError && <p className="text-xs muted note">{checkError}</p>}
              </div>
            )}
            {!pagesOn && status === "active" && <p className="text-sm note">Turn on public pages or the ideas portal to show something here.</p>}
            {isAdmin && (
              <div className="row gap-2" style={{ flexWrap: "wrap" }}>
                {status !== "active" && <Btn onClick={() => run(checkCustomDomain)} disabled={pending}>{pending ? "Checking…" : "Check now"}</Btn>}
                <Btn variant="ghost" onClick={() => run(removeCustomDomain)} disabled={pending}>Remove</Btn>
                {checkedAt && status !== "active" && <span className="text-xs muted center row">Checked {checkedAt}</span>}
              </div>
            )}
          </div>
        )}
        {!isAdmin && <p className="text-xs muted note">Only workspace admins can change this.</p>}
        {error && (
          <div role="alert" className="text-sm" style={{
            background: "var(--err-bg)", border: "1px solid var(--err-border)", color: "var(--err-text)",
            borderRadius: "var(--r-sm)", padding: "8px 10px",
          }}>{error}</div>
        )}
      </div>
    </Card>
  );
}
