"use client";

import { useState, useTransition } from "react";
import { Btn, Card, CardHead, Dropdown, Pill, Switch } from "@crumb/ui";
import { MultiPick } from "@/components/MultiPick";
import { useConfirm } from "@/components/confirm";
import { REDACT_KINDS, redactText, type RedactKind } from "@/lib/privacy/redact";
import {
  addRetentionRule, deletePerson, exportPerson, findPerson, removeRetentionRule, saveAiSettings, saveRedaction,
} from "./actions";

// Same list as lib/privacy/policy AI_SOURCES (server-only module).
const SOURCES = [
  { value: "native", label: "Widget, dashboard and API" },
  { value: "email", label: "Forwarded email" },
  { value: "slack", label: "Slack" },
  { value: "mcp", label: "AI assistants (MCP)" },
  { value: "extension", label: "Browser extension" },
  { value: "gong", label: "Gong" },
  { value: "zendesk", label: "Zendesk" },
  { value: "intercom", label: "Intercom" },
  { value: "freshdesk", label: "Freshdesk" },
  { value: "freshchat", label: "Freshchat" },
  { value: "github", label: "GitHub community" },
  { value: "discord", label: "Discord" },
];
const sourceLabel = (k: string) => (k === "*" ? "All sources" : SOURCES.find(s => s.value === k)?.label ?? k);

const ADMIN_NOTE = <p className="text-xs muted" style={{ margin: 0 }}>Only workspace admins can change this.</p>;
const Err = ({ e }: { e: string | null }) => (e ? <span className="text-xs" style={{ color: "var(--err-text)" }}>{e}</span> : null);

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="row gap-3 center" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
      <span className="text-sm">{label}</span>
      {children}
    </div>
  );
}

// ─── AI ─────────────────────────────────────────────────────
type AiState = { aiDisabled: boolean; aiFallbackDisabled: boolean; aiOffSources: string[] };

export function AiCard({ initial, isAdmin }: { initial: AiState; isAdmin: boolean }) {
  const [s, setS] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function save(next: AiState) {
    const prev = s;
    setS(next); setError(null);
    start(async () => {
      const r = await saveAiSettings(next);
      if (!r.ok) { setError(r.error); setS(prev); }
    });
  }

  return (
    <Card>
      <CardHead title="AI" after={<Pill>{s.aiDisabled ? "Off" : "On"}</Pill>} />
      <div className="card-body col gap-3">
        <p className="text-sm muted" style={{ margin: 0, maxWidth: "62ch" }}>
          Crumb never trains a model on your data.
        </p>
        {isAdmin ? (
          <>
            <Row label="AI features">
              <Switch on={!s.aiDisabled} disabled={pending} label="AI features" onClick={() => save({ ...s, aiDisabled: !s.aiDisabled })} />
            </Row>
            <Row label="Turn AI off for">
              <MultiPick
                size="sm"
                ariaLabel="Turn AI off for"
                none="No sources"
                disabled={pending || s.aiDisabled}
                options={SOURCES}
                value={s.aiOffSources}
                onChange={v => save({ ...s, aiOffSources: v })}
              />
            </Row>
            <Row label="Backup AI server when the main one is busy">
              <Switch
                on={!s.aiFallbackDisabled}
                disabled={pending || s.aiDisabled}
                label="Backup AI server"
                onClick={() => save({ ...s, aiFallbackDisabled: !s.aiFallbackDisabled })}
              />
            </Row>
          </>
        ) : ADMIN_NOTE}
        <Err e={error} />
      </div>
    </Card>
  );
}

// ─── Redaction ─────────────────────────────────────────────
const KIND_LABEL: Record<RedactKind, string> = {
  card: "Card numbers", ssn: "Social security numbers", bank: "Bank account numbers", email: "Email addresses", phone: "Phone numbers",
};
const SAMPLE = "My card 4242 4242 4242 4242 was charged twice. Call me at (415) 555-0132 or jo@acme.com.";

export function RedactionCard({ initial, isAdmin }: { initial: string[]; isAdmin: boolean }) {
  const [kinds, setKinds] = useState<string[]>(initial);
  const [sample, setSample] = useState(SAMPLE);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const preview = redactText(sample, kinds);

  function save(next: string[]) {
    const prev = kinds;
    setKinds(next); setError(null);
    start(async () => {
      const r = await saveRedaction(next);
      if (!r.ok) { setError(r.error); setKinds(prev); }
    });
  }

  return (
    <Card>
      <CardHead title="Redaction" after={<Pill>{kinds.length ? `${kinds.length} on` : "Off"}</Pill>} />
      <div className="card-body col gap-3">
        <p className="text-sm muted" style={{ margin: 0, maxWidth: "62ch" }}>
          Removed from customer text before it is saved or sent to AI.
        </p>
        {isAdmin ? (
          <Row label="Remove">
            <MultiPick
              size="sm"
              ariaLabel="Remove"
              none="Nothing"
              disabled={pending}
              options={REDACT_KINDS.map(k => ({ value: k, label: KIND_LABEL[k] }))}
              value={kinds}
              onChange={save}
            />
          </Row>
        ) : ADMIN_NOTE}
        <label className="col gap-1">
          <span className="eyebrow">Try it</span>
          <textarea className="input" rows={2} value={sample} onChange={e => setSample(e.target.value)} />
        </label>
        <div className="text-sm" aria-live="polite" style={{ background: "var(--cream-soft)", borderRadius: "var(--r-sm)", padding: "8px 10px" }}>
          {preview.text}
        </div>
        <Err e={error} />
      </div>
    </Card>
  );
}

// ─── Retention ─────────────────────────────────────────────
type Rule = { id: string; kind: string; source: string; days: number };
type LogRow = { id: string; reason: string; counts: Record<string, number>; at: string; by: string | null };
const KINDS = [
  { value: "feedback", label: "Requests" },
  { value: "captures", label: "Captured emails and records" },
  { value: "replays", label: "Session replays" },
];
const kindLabel = (k: string) => KINDS.find(x => x.value === k)?.label ?? k;
const DAY_PRESETS = [
  { value: "30", label: "30 days" }, { value: "90", label: "90 days" }, { value: "180", label: "180 days" },
  { value: "365", label: "1 year" }, { value: "730", label: "2 years" }, { value: "1095", label: "3 years" },
];
const daysLabel = (d: number) => DAY_PRESETS.find(p => p.value === String(d))?.label ?? `${d} days`;

function countsText(c: Record<string, number>): string {
  const parts = Object.entries(c).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k === "feedback" ? "requests" : k === "usageEvents" ? "usage events" : k}`);
  return parts.length ? parts.join(", ") : "nothing found";
}

export function RetentionCard({ rules, log, isAdmin }: { rules: Rule[]; log: LogRow[]; isAdmin: boolean }) {
  const [kind, setKind] = useState("feedback");
  const [source, setSource] = useState("*");
  const [days, setDays] = useState("365");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function add() {
    setError(null);
    start(async () => {
      const r = await addRetentionRule({ kind, source, days: Number(days) });
      if (!r.ok) setError(r.error);
    });
  }

  return (
    <Card>
      <CardHead title="Retention" after={<Pill>{rules.length ? `${rules.length} rule${rules.length === 1 ? "" : "s"}` : "Keep everything"}</Pill>} />
      <div className="card-body col gap-3">
        <p className="text-sm muted" style={{ margin: 0, maxWidth: "62ch" }}>
          Deleted every hour once older than the rule. Requests count from their last activity.
        </p>
        {rules.length > 0 && (
          <ul className="col gap-1" style={{ listStyle: "none", margin: 0, padding: 0 }}>
            {rules.map(r => (
              <li key={r.id} className="row gap-3 center" style={{ justifyContent: "space-between", padding: "6px 0", borderBottom: "var(--border)" }}>
                <span className="text-sm">
                  {kindLabel(r.kind)}{r.kind !== "replays" && <span className="muted"> · {sourceLabel(r.source)}</span>}
                </span>
                <span className="row gap-2 center">
                  <Pill>{daysLabel(r.days)}</Pill>
                  {isAdmin && (
                    <Btn sm variant="ghost" disabled={pending} onClick={() => start(async () => { await removeRetentionRule(r.id); })}>Remove</Btn>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
        {isAdmin ? (
          <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
            <Dropdown size="sm" ariaLabel="Delete" value={kind} options={KINDS} onChange={setKind} disabled={pending} />
            {kind !== "replays" && (
              <Dropdown size="sm" ariaLabel="From" value={source} options={[{ value: "*", label: "All sources" }, ...SOURCES]} onChange={setSource} disabled={pending} />
            )}
            <span className="text-sm muted">after</span>
            <Dropdown size="sm" ariaLabel="After" value={days} options={DAY_PRESETS} onChange={setDays} disabled={pending} />
            <Btn sm variant="primary" disabled={pending} onClick={add}>Add rule</Btn>
          </div>
        ) : ADMIN_NOTE}
        <Err e={error} />
        {log.length > 0 && (
          <details>
            <summary className="text-sm" style={{ cursor: "pointer" }}>Deletion log</summary>
            <ul className="col gap-1" style={{ listStyle: "none", margin: "8px 0 0", padding: 0 }}>
              {log.map(l => (
                <li key={l.id} className="text-xs row gap-2" style={{ justifyContent: "space-between" }}>
                  <span>{l.reason === "retention" ? "Retention" : "Person erased"}: {countsText(l.counts)}{l.by ? ` · ${l.by}` : ""}</span>
                  <time className="muted" dateTime={l.at}>{new Date(l.at).toLocaleString()}</time>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </Card>
  );
}

// ─── Data requests ─────────────────────────────────────────
type Summary = { email: string; found: boolean; people: number; requests: number; messages: number; files: number; captures: number; replays: number; usageEvents: number; follows: number };

export function SubjectCard({ isAdmin, backupDays }: { isAdmin: boolean; backupDays: number | null }) {
  const [email, setEmail] = useState("");
  const [found, setFound] = useState<Summary | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const confirm = useConfirm();

  function find() {
    setError(null); setDone(null); setFound(null);
    start(async () => {
      const r = await findPerson(email);
      if (!r.ok) setError(r.error); else setFound(r.value ?? null);
    });
  }
  function download() {
    start(async () => {
      const r = await exportPerson(email);
      if (!r.ok || !r.value) { setError(r.ok ? "Nothing to export." : r.error); return; }
      const url = URL.createObjectURL(new Blob([r.value], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url; a.download = `crumb-data-${email.trim().toLowerCase()}.json`; a.click();
      URL.revokeObjectURL(url);
    });
  }
  async function erase() {
    const ok = await confirm({
      title: `Erase ${email.trim()}?`,
      body: `Their requests, messages, files, recordings and usage events are deleted now.${backupDays ? ` Backups keep them for up to ${backupDays} days.` : ""} This can't be undone.`,
      confirmLabel: "Erase",
      destructive: true,
    });
    if (!ok) return;
    start(async () => {
      const r = await deletePerson(email);
      if (!r.ok) { setError(r.error); return; }
      setFound(null);
      setDone(`Erased: ${countsText(r.value?.counts ?? {})}.`);
    });
  }

  const rows: Array<[string, number]> = found ? [
    ["Requests", found.requests], ["Messages", found.messages], ["Files", found.files], ["Captured emails and records", found.captures],
    ["Session replays", found.replays], ["Usage events", found.usageEvents], ["Follows", found.follows],
  ] : [];

  return (
    <Card>
      <CardHead title="Data requests" />
      <div className="card-body col gap-3">
        <p className="text-sm muted" style={{ margin: 0, maxWidth: "62ch" }}>
          Export or erase everything about one person. Also on the API.
        </p>
        {isAdmin ? (
          <form className="row gap-2 center" style={{ flexWrap: "wrap" }} onSubmit={e => { e.preventDefault(); find(); }}>
            <input className="input" type="email" placeholder="person@company.com" aria-label="Email" value={email}
              onChange={e => { setEmail(e.target.value); setFound(null); setDone(null); }} style={{ maxWidth: 280 }} />
            <Btn sm type="submit" disabled={pending || !email.trim()}>Find</Btn>
          </form>
        ) : ADMIN_NOTE}
        {found && !found.found && <p className="text-sm muted" style={{ margin: 0 }}>Crumb holds nothing for {found.email}.</p>}
        {found && found.found && (
          <>
            <dl className="col gap-1" style={{ margin: 0 }}>
              {rows.filter(([, n]) => n > 0).map(([k, n]) => (
                <div key={k} className="row text-sm" style={{ justifyContent: "space-between", maxWidth: 360 }}>
                  <dt className="muted">{k}</dt><dd style={{ margin: 0 }}>{n}</dd>
                </div>
              ))}
            </dl>
            <div className="row gap-2">
              <Btn sm disabled={pending} onClick={download}>Export JSON</Btn>
              <Btn sm variant="danger" disabled={pending} onClick={erase}>Erase</Btn>
            </div>
          </>
        )}
        {done && <p className="text-sm" style={{ margin: 0 }}>{done}</p>}
        <Err e={error} />
      </div>
    </Card>
  );
}
