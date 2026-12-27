"use client";

import { useEffect, useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Card, CardHead, Dropdown, Pill, Switch } from "@crumb/ui";
import { STATUS_LABELS } from "@crumb/ui";
import { errorMessage } from "@/lib/action-error";
import { evidenceText } from "@/lib/ticket-evidence";
import { PUSHED_STATUSES, type EvidenceField, type ResolvedSyncConfig } from "@/lib/ticket-sync-config";
import { listProviderTargets } from "@/app/(app)/thread/[shortId]/actions";
import { loadTrackerStates, saveStatusMapping, saveSyncOptions, type TrackerState } from "./ticket-sync-actions";

// Settings, Connections: what flows from Crumb to Linear and Jira. Tracker to
// Crumb (status, project, release) is always on once the webhook is set up;
// this card is the other direction. Status push starts off, evidence starts on.

type Tracker = "linear" | "jira";
const NAME: Record<Tracker, string> = { linear: "Linear", jira: "Jira" };

// What the evidence comment shows, as one choice (Vlad's rule: choices go in
// a dropdown, not a row of checkboxes).
const PRESETS: Array<{ value: string; label: string; fields: EvidenceField[] }> = [
  { value: "all", label: "Count, ARR, top accounts and quotes", fields: ["count", "arr", "accounts", "quotes"] },
  { value: "accounts", label: "Count, ARR and top accounts", fields: ["count", "arr", "accounts"] },
  { value: "arr", label: "Count and ARR only", fields: ["count", "arr"] },
  { value: "count", label: "Request count only", fields: ["count"] },
];
const presetOf = (fields: EvidenceField[]) =>
  PRESETS.find(p => p.fields.length === fields.length && p.fields.every(f => fields.includes(f)))?.value ?? "all";

const SAMPLE = {
  requests: 7,
  customers: 4,
  arrCents: 100_200_000,
  accounts: [
    { name: "Northwind Logistics", arrCents: 42_000_000 },
    { name: "Halcyon Health", arrCents: 31_000_000 },
    { name: "Tidewater Retail", arrCents: 26_000_000 },
    { name: "Quill Studio", arrCents: 1_200_000 },
  ],
  quotes: [
    { text: "We export every Friday and it times out on our biggest region.", account: "Northwind Logistics" },
    { text: "Finance needs this CSV for quarter close.", account: "Halcyon Health" },
  ],
  links: [{ shortId: "FB-42", url: "https://crumb.example.com/thread/FB-42" }],
};

export function TwoWaySync({ linear, jira, config, demo = false }: {
  linear: boolean;
  jira: boolean;
  config: ResolvedSyncConfig;
  demo?: boolean;
}) {
  const router = useRouter();
  const [push, setPush] = useState(config.pushStatus);
  const [evidenceOn, setEvidenceOn] = useState(config.evidence.enabled);
  const [preset, setPreset] = useState(presetOf(config.evidence.fields));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const fields = PRESETS.find(p => p.value === preset)!.fields;

  function save(input: Parameters<typeof saveSyncOptions>[0]) {
    setError(null);
    if (demo) return;
    start(async () => {
      const r = await saveSyncOptions(input);
      if (!r.ok) setError(errorMessage(r.error));
      else router.refresh();
    });
  }

  const on = push || evidenceOn;
  return (
    <Card>
      <CardHead title="Two-way sync" after={<Pill solid={on}>{on ? "On" : "Off"}</Pill>} />
      <div className="card-body col gap-4">
        <p className="text-sm note" style={{ margin: 0 }}>
          Ticket status, project and release flow from {[linear && "Linear", jira && "Jira"].filter(Boolean).join(" and ")} into Crumb.
          These settings send Crumb&apos;s side back.
        </p>

        <section className="col gap-2">
          <div className="row gap-3 center" style={{ justifyContent: "space-between" }}>
            <div className="col" style={{ gap: 2 }}>
              <span className="text-sm" style={{ fontWeight: 500 }}>Move tickets with the request</span>
              <span className="text-xs muted">When a request&apos;s status changes, its linked tickets move to the state mapped below.</span>
            </div>
            <Switch
              on={push}
              label="Move tickets with the request"
              disabled={pending}
              onClick={() => { setPush(!push); save({ pushStatus: !push }); }}
            />
          </div>
          {push && <StatusMapping linear={linear} jira={jira} demo={demo} />}
        </section>

        <section className="col gap-2" style={{ borderTop: "var(--border)", paddingTop: 14 }}>
          <div className="row gap-3 center" style={{ justifyContent: "space-between" }}>
            <div className="col" style={{ gap: 2 }}>
              <span className="text-sm" style={{ fontWeight: 500 }}>Customer evidence on tickets</span>
              <span className="text-xs muted">
                Crumb keeps one comment current on each linked ticket. Everyone who can see the ticket can read it.
              </span>
            </div>
            <Switch
              on={evidenceOn}
              label="Customer evidence on tickets"
              disabled={pending}
              onClick={() => { setEvidenceOn(!evidenceOn); save({ evidence: { enabled: !evidenceOn, fields } }); }}
            />
          </div>
          {evidenceOn && (
            <>
              <div className="row gap-2 center" style={{ flexWrap: "wrap", minWidth: 0, maxWidth: "100%" }}>
                <span className="eyebrow">The comment shows</span>
                <Dropdown
                  ariaLabel="The comment shows"
                  value={preset}
                  disabled={pending}
                  buttonStyle={{ maxWidth: "100%" }}
                  onChange={(v) => { setPreset(v); save({ evidence: { enabled: true, fields: PRESETS.find(p => p.value === v)!.fields } }); }}
                  options={PRESETS.map(p => ({ value: p.value, label: p.label }))}
                />
              </div>
              <div className="col gap-1">
                <span className="eyebrow">Preview</span>
                <pre className="code text-xs" style={{ whiteSpace: "pre-wrap", margin: 0, lineHeight: 1.55 }}>
                  {evidenceText(SAMPLE, fields)}
                </pre>
              </div>
            </>
          )}
        </section>
        {error && <span className="text-xs" style={{ color: "var(--err-text)" }}>{error}</span>}
      </div>
    </Card>
  );
}

function StatusMapping({ linear, jira, demo }: { linear: boolean; jira: boolean; demo: boolean }) {
  const [targets, setTargets] = useState<Array<{ value: string; label: string }> | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  const [states, setStates] = useState<TrackerState[] | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  // Every Linear team and Jira project, in one list.
  useEffect(() => {
    if (demo) {
      setTargets([{ value: "linear:demo", label: "Linear · Platform (ENG)" }]);
      return;
    }
    let live = true;
    (async () => {
      const lists = await Promise.all(([linear && "linear", jira && "jira"].filter(Boolean) as Tracker[]).map(async p => {
        const r = await listProviderTargets(p).catch(() => null);
        return r?.ok ? r.targets.map(t => ({ value: `${p}:${t.id}`, label: `${NAME[p]} · ${t.label}` })) : [];
      }));
      if (live) setTargets(lists.flat());
    })();
    return () => { live = false; };
  }, [linear, jira, demo]);

  function pick(value: string) {
    setTarget(value);
    setStates(null);
    setSaved(false);
    setError(null);
    const [p, ...rest] = value.split(":");
    if (demo) {
      setStates([
        { id: "t", name: "Todo", category: "todo" }, { id: "p", name: "In Progress", category: "doing" },
        { id: "d", name: "Done", category: "done" }, { id: "c", name: "Canceled", category: "canceled" },
      ]);
      setMapping({ planned: "t", progress: "p", shipped: "d", declined: "c" });
      return;
    }
    start(async () => {
      const r = await loadTrackerStates(p as Tracker, rest.join(":"));
      if (!r.ok) { setError(errorMessage(r.error)); return; }
      setStates(r.states);
      // Saved mapping first; the suggestion fills only what was never set.
      setMapping(Object.keys(r.mapping).length ? r.mapping : r.suggested);
    });
  }

  function saveMapping() {
    if (!target || demo) { setSaved(true); return; }
    const [p, ...rest] = target.split(":");
    start(async () => {
      const r = await saveStatusMapping(p as Tracker, rest.join(":"), mapping);
      if (r.ok) setSaved(true);
      else setError(errorMessage(r.error));
    });
  }

  return (
    <div className="col gap-2" style={{ paddingLeft: 2 }}>
      <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
        <span className="eyebrow">Map statuses for</span>
        <Dropdown
          ariaLabel="Map statuses for"
          value={target}
          placeholder={targets ? "Choose a team or project" : "Loading…"}
          disabled={!targets || pending}
          searchable={(targets?.length ?? 0) > 8}
          onChange={pick}
          options={targets ?? []}
        />
      </div>
      {states && (
        <table className="text-sm" style={{ borderCollapse: "collapse", maxWidth: 460 }}>
          <thead>
            <tr>
              <th className="eyebrow" style={{ textAlign: "left", padding: "4px 12px 4px 0" }}>In Crumb</th>
              <th className="eyebrow" style={{ textAlign: "left", padding: "4px 0" }}>Moves the ticket to</th>
            </tr>
          </thead>
          <tbody>
            {PUSHED_STATUSES.map(s => (
              <tr key={s}>
                <td style={{ padding: "4px 12px 4px 0", whiteSpace: "nowrap" }}>{STATUS_LABELS[s]}</td>
                <td style={{ padding: "4px 0" }}>
                  <Dropdown
                    ariaLabel={`${STATUS_LABELS[s]} moves the ticket to`}
                    value={mapping[s] ?? ""}
                    disabled={pending}
                    onChange={(v) => { setSaved(false); setMapping(m => ({ ...m, [s]: v })); }}
                    options={[{ value: "", label: "Don't move it" }, ...states.map(st => ({ value: st.id, label: st.name }))]}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {states && (
        <div className="row gap-2 center">
          <Btn sm variant="primary" onClick={saveMapping} disabled={pending}>{pending ? "Saving…" : "Save mapping"}</Btn>
          {saved && <span className="text-xs muted" role="status">Saved.</span>}
        </div>
      )}
      {error && <span className="text-xs" style={{ color: "var(--err-text)" }}>{error}</span>}
    </div>
  );
}
