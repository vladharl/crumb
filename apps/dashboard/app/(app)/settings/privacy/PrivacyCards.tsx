"use client";

import { useState } from "react";
import { attempt, useTransition } from "@/lib/use-save";
import { Btn, Card, CardHead, Dropdown, Pill, Switch } from "@crumb/ui";
import Link from "next/link";
import { MultiPick } from "@/components/MultiPick";
import { useConfirm } from "@/components/confirm";
import { BASIC_REDACT_KINDS, redactText, type RedactKind } from "@/lib/privacy/redact";
import { FIELD_LABEL, PhiOriginal, WHY_LABEL } from "@/components/PhiOriginal";
import { offeredOptions } from "@/lib/integrations/feedback/offered";
import {
  addRetentionRule, deletePerson, exportPerson, findPerson, removeRetentionRule, saveAiSettings, savePhi, saveRedaction,
  startSpotCheckAction,
} from "./actions";
import { LocalDate } from "@/components/LocalDate";

// Same list as lib/privacy/policy AI_SOURCES (server-only module).
const SOURCES = [
  { value: "native", label: "Widget, dashboard and API" },
  { value: "email", label: "Forwarded email" },
  { value: "line", label: "Chat assistant (the one customers talk to)" },
  { value: "slack", label: "Slack" },
  { value: "mcp", label: "AI assistants (MCP)" },
  { value: "extension", label: "Browser extension" },
  { value: "gong", label: "Gong" },
  { value: "zendesk", label: "Zendesk" },
  { value: "intercom", label: "Intercom" },
  { value: "freshdesk", label: "Freshdesk" },
  { value: "freshchat", label: "Freshchat" },
  { value: "pendo", label: "Pendo" },
  { value: "qualtrics", label: "Qualtrics" },
  { value: "github", label: "GitHub community" },
  { value: "discord", label: "Discord" },
  { value: "appstore", label: "App Store and TestFlight" },
  { value: "googleplay", label: "Google Play" },
  { value: "reddit", label: "Reddit" },
  { value: "x", label: "X" },
  { value: "discourse", label: "Discourse" },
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

export function AiCard({ initial, isAdmin, inUse }: { initial: AiState; isAdmin: boolean; inUse: string[] }) {
  const [s, setS] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function save(next: AiState) {
    const prev = s;
    setS(next); setError(null);
    start(async () => {
      const r = await attempt(saveAiSettings(next));
      if (!r.ok) { setError(r.error); setS(prev); }
    });
  }

  return (
    <Card>
      <CardHead title="AI" after={<Pill>{s.aiDisabled ? "Off" : "On"}</Pill>} />
      <div className="card-body col gap-3">
        <p className="text-sm muted" style={{ margin: 0 }}>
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
                options={offeredOptions(SOURCES, [...inUse, ...s.aiOffSources])}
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
  phi: "Health information",
};
const SAMPLE = "My card 4242 4242 4242 4242 was charged twice. Call me at (415) 555-0132 or jo@acme.com.";

export function RedactionCard({ initial, isAdmin }: { initial: string[]; isAdmin: boolean }) {
  // "phi" has its own card; this one keeps it as it is.
  const [kinds, setKinds] = useState<string[]>(initial.filter(k => k !== "phi"));
  const [sample, setSample] = useState(SAMPLE);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const preview = redactText(sample, kinds);

  function save(next: string[]) {
    const prev = kinds;
    setKinds(next); setError(null);
    start(async () => {
      const r = await attempt(saveRedaction(next));
      if (!r.ok) { setError(r.error); setKinds(prev); }
    });
  }

  return (
    <Card>
      <CardHead title="Redaction" after={<Pill>{kinds.length ? `${kinds.length} on` : "Off"}</Pill>} />
      <div className="card-body col gap-3">
        <p className="text-sm muted" style={{ margin: 0 }}>
          Removed from customer text before it is saved or sent to AI.
        </p>
        {isAdmin ? (
          <Row label="Remove">
            <MultiPick
              size="sm"
              ariaLabel="Remove"
              none="Nothing"
              disabled={pending}
              options={BASIC_REDACT_KINDS.map(k => ({ value: k, label: KIND_LABEL[k] }))}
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
  { value: "logs", label: "Page logs" },
];
// Only the widget makes these, so a rule has no source to pick.
const hasSource = (k: string) => k !== "replays" && k !== "logs";
const kindLabel = (k: string) => KINDS.find(x => x.value === k)?.label ?? k;
const DAY_PRESETS = [
  { value: "30", label: "30 days" }, { value: "90", label: "90 days" }, { value: "180", label: "180 days" },
  { value: "365", label: "1 year" }, { value: "730", label: "2 years" }, { value: "1095", label: "3 years" },
];
const daysLabel = (d: number) => DAY_PRESETS.find(p => p.value === String(d))?.label ?? `${d} days`;

function countsText(c: Record<string, number>): string {
  const parts = Object.entries(c).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k === "feedback" ? "requests" : k === "usageEvents" ? "usage events" : k === "outcomes" ? "churn and conversion records" : k}`);
  return parts.length ? parts.join(", ") : "nothing found";
}

export function RetentionCard({ rules, log, isAdmin, inUse }: { rules: Rule[]; log: LogRow[]; isAdmin: boolean; inUse: string[] }) {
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
        <p className="text-sm muted" style={{ margin: 0 }}>
          Deleted every hour once older than the rule. Requests count from their last activity.
        </p>
        {rules.length > 0 && (
          <ul className="col gap-1" style={{ listStyle: "none", margin: 0, padding: 0 }}>
            {rules.map(r => (
              <li key={r.id} className="row gap-3 center" style={{ justifyContent: "space-between", padding: "6px 0", borderBottom: "var(--border)" }}>
                <span className="text-sm">
                  {kindLabel(r.kind)}{hasSource(r.kind) && <span className="muted"> · {sourceLabel(r.source)}</span>}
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
            {hasSource(kind) && (
              <Dropdown size="sm" ariaLabel="From" value={source} options={[{ value: "*", label: "All sources" }, ...offeredOptions(SOURCES, inUse)]} onChange={setSource} disabled={pending} />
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
                  <LocalDate className="muted" at={l.at} time />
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
type Summary = { email: string; found: boolean; people: number; requests: number; messages: number; files: number; captures: number; replays: number; usageEvents: number; follows: number; signals: number; outcomes: number };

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
    ["Reviews and posts", found.signals], ["Churn and conversion records", found.outcomes],
  ] : [];

  return (
    <Card>
      <CardHead title="Data requests" />
      <div className="card-body col gap-3">
        <p className="text-sm muted" style={{ margin: 0 }}>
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

// ─── Health information (Enterprise) ────────────────────────
export type PhiSettings = { on: boolean; scanFiles: boolean; vault: boolean; vaultDays: number };
const VAULT_DAYS = [
  { value: "7", label: "7 days" }, { value: "30", label: "30 days" }, { value: "90", label: "90 days" }, { value: "365", label: "1 year" },
];
const PHI_SAMPLE = "Patient: Maria Gonzalez, DOB 03/14/1957, MRN 00482913. The labs tab freezes when I open her chart.";

export function PhiCard({ initial, isAdmin, entitled, vaultReady }: {
  initial: PhiSettings; isAdmin: boolean; entitled: boolean; vaultReady: boolean;
}) {
  const [s, setS] = useState(initial);
  const [sample, setSample] = useState(PHI_SAMPLE);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function save(next: PhiSettings) {
    const prev = s;
    setS(next); setError(null);
    start(async () => {
      const r = await attempt(savePhi(next));
      if (!r.ok) { setError(r.error); setS(prev); }
    });
  }

  if (!entitled) {
    return (
      <Card id="phi">
        <CardHead title="Health information" after={<Pill>Enterprise</Pill>} />
        <div className="card-body">
          <p className="text-sm muted" style={{ margin: 0 }}>
            Removes the 18 HIPAA identifiers from text and screenshots. Part of Crumb Enterprise.
          </p>
        </div>
      </Card>
    );
  }

  return (
    <Card id="phi">
      <CardHead title="Health information" after={<Pill variant={s.on ? "green" : undefined}>{s.on ? "On" : "Off"}</Pill>} />
      <div className="card-body col gap-3">
        <p className="text-sm muted" style={{ margin: 0 }}>
          Removes the 18 HIPAA identifiers before anyone, or any AI, sees them.
        </p>
        {isAdmin ? (
          <>
            <Row label="Remove health information">
              <Switch on={s.on} disabled={pending} label="Remove health information" onClick={() => save({ ...s, on: !s.on })} />
            </Row>
            <Row label="Scan uploaded files and screenshots">
              <Switch on={s.scanFiles} disabled={pending || !s.on} label="Scan uploaded files" onClick={() => save({ ...s, scanFiles: !s.scanFiles })} />
            </Row>
            <Row label="Keep originals in a sealed vault">
              <Switch on={s.vault && vaultReady} disabled={pending || !s.on || !vaultReady} label="Keep originals" onClick={() => save({ ...s, vault: !s.vault })} />
            </Row>
            {!vaultReady && <p className="text-xs muted" style={{ margin: 0 }}>The vault needs CRUMB_ENCRYPTION_KEY on the server.</p>}
            {s.vault && vaultReady && (
              <Row label="Delete originals after">
                <Dropdown size="sm" ariaLabel="Delete originals after" value={String(s.vaultDays)} options={VAULT_DAYS}
                  disabled={pending} onChange={v => save({ ...s, vaultDays: Number(v) })} />
              </Row>
            )}
            <Row label="Who can open it">
              <Link href="/settings/team?tab=roles" className="text-sm">Team &amp; roles</Link>
            </Row>
          </>
        ) : ADMIN_NOTE}
        {s.on && (
          <>
            <label className="col gap-1">
              <span className="eyebrow">Try it</span>
              <textarea className="input" rows={2} value={sample} onChange={e => setSample(e.target.value)} />
            </label>
            <div className="text-sm" aria-live="polite" style={{ background: "var(--cream-soft)", borderRadius: "var(--r-sm)", padding: "8px 10px" }}>
              {redactText(sample, ["phi"]).text}
            </div>
          </>
        )}
        <Err e={error} />
      </div>
    </Card>
  );
}

// Reviewers only: open PHI reports and what the vault holds.
type ReportRow = { id: string; shortId: string; status: string; by: string | null; at: string; removed: number; resolvedBy: string | null };
type VaultRow = { id: string; shortId: string | null; filename: string | null; field: string; why: string; at: string; expiresAt: string | null };
const STATUS_LABEL: Record<string, string> = { open: "Quarantined", confirmed: "PHI removed", released: "Released" };

type SpotRow = { id: string; at: string; by: string | null; size: number; checked: number; missed: number; finished: boolean };

const pct = (n: number, d: number) => `${(Math.floor((1000 * n) / d) / 10).toFixed(1)}%`;

function SpotChecks({ checks }: { checks: SpotRow[] }) {
  const [size, setSize] = useState("1000");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const begin = () => start(async () => {
    setError(null);
    const r = await startSpotCheckAction(Number(size));
    if (!r.ok) { setError(r.error); return; }
    window.location.href = `/settings/privacy/spot-check/${r.value}`;
  });
  return (
    <div className="col gap-2">
      <div className="row gap-2 center">
        <Dropdown size="sm" ariaLabel="Sample size" value={size} onChange={setSize}
          options={[{ value: "100", label: "100 requests" }, { value: "500", label: "500 requests" }, { value: "1000", label: "1,000 requests" }]} />
        <Btn sm onClick={begin} disabled={pending}>{pending ? "Drawing sample…" : "Start a spot check"}</Btn>
      </div>
      {error && <p className="text-sm" style={{ color: "var(--rust-deep)", margin: 0 }}>{error}</p>}
      {checks.length ? (
        <ul className="col gap-1" style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {checks.map(c => (
            <li key={c.id} className="row gap-3 center" style={{ justifyContent: "space-between", padding: "6px 0", borderBottom: "var(--border)" }}>
              <a className="text-sm" href={`/settings/privacy/spot-check/${c.id}`} style={{ color: "inherit", textDecoration: "none" }}>
                <LocalDate at={c.at} />
                <span className="muted"> · {c.checked.toLocaleString("en-US")} of {c.size.toLocaleString("en-US")} checked{c.by ? ` by ${c.by}` : ""}</span>
              </a>
              {c.checked ? (
                <Pill variant={c.missed ? "rust" : "green"}>{pct(c.checked - c.missed, c.checked)} clean{c.missed ? ` · ${c.missed} missed` : ""}</Pill>
              ) : <Pill>Not started</Pill>}
            </li>
          ))}
        </ul>
      ) : <p className="text-sm muted" style={{ margin: 0 }}>Read a random sample of requests from the last 90 days and mark any PHI that redaction missed.</p>}
    </div>
  );
}

export function PhiReviewCard({ reports, vault, checks }: { reports: ReportRow[]; vault: VaultRow[]; checks: SpotRow[] }) {
  const [show, setShow] = useState("reports");
  const open = reports.filter(r => r.status === "open").length;
  return (
    <Card id="phi-review">
      <CardHead title="PHI reports, vault and spot checks" after={<Pill variant={open ? "rust" : undefined}>{open ? `${open} open` : "None open"}</Pill>} />
      <div className="card-body col gap-3">
        <Row label="Show">
          <Dropdown size="sm" ariaLabel="Show" value={show} onChange={setShow}
            options={[{ value: "reports", label: `Reports (${reports.length})` }, { value: "vault", label: `Vault (${vault.length})` }, { value: "spot", label: `Spot checks (${checks.length})` }]} />
        </Row>
        {show === "spot" ? <SpotChecks checks={checks} /> : show === "reports" ? (
          reports.length ? (
            <ul className="col gap-1" style={{ listStyle: "none", margin: 0, padding: 0 }}>
              {reports.map(r => (
                <li key={r.id} data-gone={`/thread/${r.shortId}`} className="row gap-3 center" style={{ justifyContent: "space-between", padding: "6px 0", borderBottom: "var(--border)" }}>
                  <a className="text-sm" href={`/thread/${r.shortId}`} style={{ color: "inherit", textDecoration: "none" }}>
                    <span className="mono">{r.shortId}</span>
                    <span className="muted"> · reported {r.by ? `by ${r.by} ` : ""}<LocalDate at={r.at} /></span>
                  </a>
                  <Pill variant={r.status === "open" ? "rust" : undefined}>
                    {STATUS_LABEL[r.status] ?? r.status}{r.status === "confirmed" && r.removed ? ` (${r.removed})` : ""}
                  </Pill>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm muted" style={{ margin: 0 }}>Nobody has reported missed PHI.</p>
        ) : vault.length ? (
          <div className="col gap-1">
            {vault.map(v => (
              <PhiOriginal key={v.id} id={v.id}
                label={`${v.shortId ?? v.filename ?? "File"} · ${v.field === "file" && v.filename ? v.filename : FIELD_LABEL[v.field] ?? v.field} · ${WHY_LABEL[v.why] ?? v.why}${v.expiresAt ? ` · deleted ${new Date(v.expiresAt).toLocaleDateString()}` : ""}`} />
            ))}
          </div>
        ) : <p className="text-sm muted" style={{ margin: 0 }}>The vault is empty.</p>}
      </div>
    </Card>
  );
}
