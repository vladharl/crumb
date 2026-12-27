"use client";

import Link from "next/link";
import { useState } from "react";
import { attempt, useTransition } from "@/lib/use-save";
import { Card, CardHead, Switch } from "@crumb/ui";
import { errorMessage } from "@/lib/action-error";
import type { Line } from "@/lib/line/config";
import { CopySnippetButton } from "../install/CopySnippetButton";
import { saveLine } from "./actions";

export function LineSettings({ initial, isAdmin, cloud, entitled, modelReady, url, qrSvg, snippet, emailAddress }: {
  initial: Line;
  isAdmin: boolean;
  cloud: boolean;
  entitled: boolean;
  modelReady: boolean;
  url: string;
  qrSvg: string;
  snippet: string;
  emailAddress: string | null;
}) {
  const [cfg, setCfg] = useState(initial);
  const [draft, setDraft] = useState({ greeting: initial.greeting, safety: initial.safetyEmails.join(", "), account: initial.accountName, cap: String(initial.dailyCap), sales: initial.salesContact ?? "", support: initial.supportContact ?? "" });
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();
  const locked = !isAdmin || !cloud || !entitled;

  const save = (next: Line) => {
    const before = cfg;
    setCfg(next);
    setError(null);
    setSaved(false);
    start(async () => {
      const r = await attempt(saveLine(next));
      if (!r.ok) { setCfg(before); setError(errorMessage(r.error)); }
      else setSaved(true);
    });
  };

  const saveText = () => save({
    ...cfg,
    greeting: draft.greeting,
    safetyEmails: draft.safety.split(/[\s,;]+/).filter(Boolean),
    accountName: draft.account,
    dailyCap: Number(draft.cap) || cfg.dailyCap,
    salesContact: draft.sales.trim() || null,
    supportContact: draft.support.trim() || null,
  });

  return (
    <>
      <Card>
        <CardHead title="Chat assistant" />
        <div className="card-body col gap-4">
          <p className="text-sm note" style={{ margin: 0 }}>
            An assistant your customers talk to instead of filling in a form. It only takes product feedback: it asks one or two
            questions, files a request, and answers from your public roadmap. Every chat ends in a request, and the chat is in that request&apos;s Trail.
          </p>
          {!cloud && <p className="text-sm note" style={{ margin: 0 }}>The chat assistant runs on Crumb Cloud only.</p>}
          {cloud && !entitled && <p className="text-sm note" style={{ margin: 0 }}>The chat assistant needs the Team plan. <Link href="/settings/billing">See plans</Link></p>}
          {cloud && entitled && !modelReady && <p className="text-sm note" style={{ margin: 0 }}>The AI service isn&apos;t reachable right now. Messages still reach your team.</p>}
          <label className="row gap-3 center" style={{ opacity: pending ? 0.55 : 1, cursor: locked ? "default" : "pointer" }}>
            <Switch on={cfg.enabled} onClick={() => !pending && !locked && save({ ...cfg, enabled: !cfg.enabled })} disabled={locked} />
            <span className="text-sm fw-med">Turn on the chat assistant</span>
          </label>
          {!isAdmin && <p className="text-xs muted note" style={{ margin: 0 }}>Only workspace admins can change this.</p>}
          {cfg.enabled && (
            <div className="row gap-3 center">
              <span className="eyebrow" style={{ width: 72, flexShrink: 0 }}>Chat link</span>
              <a href={url} target="_blank" rel="noreferrer" className="mono text-xs truncate grow" style={{ color: "var(--text)" }}>{url}</a>
              <CopySnippetButton snippet={url} label="Copy the chat link" />
            </div>
          )}
          {cfg.enabled && <p className="text-2xs muted" style={{ margin: 0 }}>No sign-in. Share it on receipts, invoices, texts or a printed sign.</p>}
        </div>
      </Card>

      {cfg.enabled && (
        <Card>
          <CardHead title="Where customers find it" />
          <div className="card-body col gap-5">
            <div className="row gap-4" style={{ alignItems: "flex-start", flexWrap: "wrap" }}>
              <div aria-label={`QR code for ${url}`} role="img" style={{ width: 132, height: 132, flexShrink: 0, borderRadius: 8, overflow: "hidden", border: "var(--border)" }}
                dangerouslySetInnerHTML={{ __html: qrSvg }} />
              <div className="col gap-2 grow" style={{ minWidth: 200 }}>
                <span className="field-label">QR code</span>
                <span className="text-sm">Print it on receipts, invoices, a sign at the counter or a sticker in the cab. A phone camera opens the chat.</span>
                <a className="btn sm" style={{ alignSelf: "flex-start" }} download="crumb-line-qr.svg"
                  href={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrSvg)}`}>Download QR code</a>
              </div>
            </div>
            <div className="col gap-2">
              <span className="field-label">By email</span>
              {emailAddress ? (
                <>
                  <span className="text-sm">Customers can email this address, or forward your support address to it. The assistant answers by email and files a request.</span>
                  <div className="row gap-3 center">
                    <code className="mono text-xs truncate grow" style={{ padding: "8px 10px", borderRadius: 8, background: "var(--surface-2)" }}>{emailAddress}</code>
                    <CopySnippetButton snippet={emailAddress} label="Copy the address" />
                  </div>
                </>
              ) : (
                <span className="text-sm muted">Email needs inbound mail set up for this Crumb (CRUMB_INBOUND_DOMAIN and CRUMB_INBOUND_SECRET).</span>
              )}
            </div>
            <div className="col gap-2">
              <span className="field-label">On your website</span>
              <span className="text-sm">Paste this before <code>&lt;/body&gt;</code>. It adds a &ldquo;Talk to us&rdquo; button that opens the chat. No sign-in.</span>
              <div className="row gap-3 center">
                <code className="mono text-xs truncate grow" style={{ padding: "8px 10px", borderRadius: 8, background: "var(--surface-2)" }}>{snippet}</code>
                <CopySnippetButton snippet={snippet} label="Copy the snippet" />
              </div>
            </div>
          </div>
        </Card>
      )}

      <Card>
        <CardHead title="How it talks" />
        <div className="card-body col gap-4">
          <label className="col gap-2">
            <span className="field-label">First message</span>
            <textarea className="input" rows={2} maxLength={300} disabled={locked || pending} value={draft.greeting}
              onChange={e => setDraft({ ...draft, greeting: e.target.value })} />
            <span className="text-2xs muted">It always starts by saying it&apos;s an automated assistant and that a person is one message away.</span>
          </label>
          <label className="col gap-2">
            <span className="field-label">Safety alerts go to</span>
            <input className="input" disabled={locked || pending} value={draft.safety} placeholder="Every admin"
              onChange={e => setDraft({ ...draft, safety: e.target.value })} />
            <span className="text-2xs muted">Emailed at once when a customer may be in danger. Separate addresses with commas.</span>
          </label>
          <label className="col gap-2">
            <span className="field-label">Sales questions go to</span>
            <input className="input" maxLength={200} disabled={locked || pending} value={draft.sales} placeholder="sales@yourcompany.com or https://…"
              onChange={e => setDraft({ ...draft, sales: e.target.value })} />
            <span className="text-2xs muted">Price, plans, a demo or a contract. The assistant never answers these itself: it gives this contact and passes the chat to your team.</span>
          </label>
          <label className="col gap-2">
            <span className="field-label">Everything else goes to</span>
            <input className="input" maxLength={200} disabled={locked || pending} value={draft.support} placeholder="help@yourcompany.com or https://…"
              onChange={e => setDraft({ ...draft, support: e.target.value })} />
            <span className="text-2xs muted">The assistant only takes product feedback. Account help, how-to and anything off topic get this contact instead of an answer.</span>
          </label>
          <label className="col gap-2">
            <span className="field-label">Customer for people who name no business</span>
            <input className="input" maxLength={120} disabled={locked || pending} value={draft.account}
              onChange={e => setDraft({ ...draft, account: e.target.value })} />
          </label>
          <label className="col gap-2">
            <span className="field-label">New conversations a day</span>
            <input className="input" inputMode="numeric" style={{ maxWidth: 140 }} disabled={locked || pending} value={draft.cap}
              onChange={e => setDraft({ ...draft, cap: e.target.value.replace(/\D/g, "") })} />
            <span className="text-2xs muted">Past this, messages go straight to your team without the assistant.</span>
          </label>
          <div className="row gap-3 center">
            <button className="btn primary sm" disabled={locked || pending} onClick={saveText}>Save</button>
            {saved && !pending && <span className="text-xs muted" role="status">Saved</span>}
            {error && <span role="alert" className="text-sm" style={{ color: "var(--err-text)" }}>{error}</span>}
          </div>
        </div>
      </Card>
    </>
  );
}
