"use client";

import { useState } from "react";
import { attempt, useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Dropdown, Ic, Switch } from "@crumb/ui";
import { useConfirm } from "@/components/confirm";
import { errorMessage } from "@/lib/action-error";
import { ANALYTICS_NAMES, MAX_SELECTED, type AnalyticsProvider } from "@/lib/integrations/analytics/types";
import { connectAnalytics, disconnectAnalytics, setCohortSelected, syncCohortsNow } from "./cohort-actions";

// Settings > Connections > Product analytics: connect PostHog or Amplitude,
// then switch on the cohorts to filter requests by (Inbox, Insights, Map).

export type CohortView = { id: string; name: string; size: number | null; matched: number; selected: boolean; error: string | null };
export type AnalyticsView = {
  provider: AnalyticsProvider; region: string; projectId: string | null;
  lastSynced: string | null; error: string | null; cohorts: CohortView[];
};

function cohortError(code: string): string {
  switch (code) {
    case "bad_key":        return "That doesn't look like the right key. Check the steps below.";
    case "bad_project":    return "The project ID is the number in your PostHog project's URL.";
    case "key_rejected":   return "The tool didn't accept that key.";
    case "not_found":      return "The key works, but that project wasn't found.";
    case "unreachable":    return "Couldn't reach the tool. Try again in a minute.";
    case "too_many":       return `Up to ${MAX_SELECTED} cohorts at once.`;
    case "sync_failed":    return "The sync didn't finish. Crumb tries again next hour.";
    case "plan_required":  return "Cohorts are paused on your current plan.";
    case "demo_read_only": return "The demo is read-only.";
    default:               return errorMessage(code);
  }
}

const errStyle = { color: "var(--err-text)" } as const;
const TOOLS = [{ value: "posthog", label: "PostHog" }, { value: "amplitude", label: "Amplitude" }];
const REGIONS = [{ value: "us", label: "US cloud" }, { value: "eu", label: "EU cloud" }];

export function AnalyticsConnectForm({ taken }: { taken: AnalyticsProvider[] }) {
  const router = useRouter();
  const free = TOOLS.filter(t => !taken.includes(t.value as AnalyticsProvider));
  const [tool, setTool] = useState<AnalyticsProvider>((free[0]?.value ?? "posthog") as AnalyticsProvider);
  const [region, setRegion] = useState("us");
  const [projectId, setProjectId] = useState("");
  const [key, setKey] = useState("");
  const [secretKey, setSecretKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (!free.length) return null;
  const ph = tool === "posthog";
  const ready = key.trim() && (ph ? projectId.trim() : secretKey.trim());
  return (
    <form
      className="col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setError(null);
          const r = await connectAnalytics({ provider: tool, region, projectId, key, secretKey });
          if (r.ok) { setKey(""); setSecretKey(""); router.refresh(); }
          else setError(cohortError(r.error));
        });
      }}
    >
      <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
        <Dropdown size="sm" ariaLabel="Tool" value={tool} options={free} onChange={(v) => setTool(v as AnalyticsProvider)} />
        <Dropdown size="sm" ariaLabel="Region" value={region} options={REGIONS} onChange={setRegion} />
        {ph && (
          <input className="input mono" inputMode="numeric" value={projectId} onChange={(e) => setProjectId(e.target.value)}
            placeholder="Project ID" aria-label="PostHog project ID" style={{ width: 130 }} />
        )}
      </div>
      <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
        <input className="input mono" type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)}
          placeholder={ph ? "phx_…" : "API key"} aria-label={ph ? "PostHog personal API key" : "Amplitude API key"} style={{ flex: "1 1 200px", maxWidth: 300 }} />
        {!ph && (
          <input className="input mono" type="password" autoComplete="off" spellCheck={false} value={secretKey} onChange={(e) => setSecretKey(e.target.value)}
            placeholder="Secret key" aria-label="Amplitude secret key" style={{ flex: "1 1 200px", maxWidth: 300 }} />
        )}
        <Btn sm variant="primary" type="submit" disabled={pending || !ready} icon={<Ic.plug style={{ width: 12, height: 12 }} />}>
          {pending ? "Checking…" : `Connect ${ANALYTICS_NAMES[tool]}`}
        </Btn>
      </div>
      {ph ? (
        <ol className="text-xs muted" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.6 }}>
          <li>In PostHog, open <b>Settings</b>, then <b>Personal API keys</b>, and create a key</li>
          <li>Give it <b>Cohort: Read</b> and <b>Person: Read</b> for this project</li>
        </ol>
      ) : (
        <ol className="text-xs muted" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.6 }}>
          <li>In Amplitude, open the project&apos;s <b>General</b> settings and copy the API key and secret key</li>
          <li>Needs the Behavioral Cohorts API (Growth or Enterprise)</li>
        </ol>
      )}
      {error && <span className="text-xs" style={errStyle}>{error}</span>}
    </form>
  );
}

function CohortRow({ c, canEdit }: { c: CohortView; canEdit: boolean }) {
  const router = useRouter();
  const [on, setOn] = useState(c.selected);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const people = c.size === null ? null : `${c.size.toLocaleString("en-US")} ${c.size === 1 ? "person" : "people"}`;
  return (
    <li className="row gap-3 center" style={{ justifyContent: "space-between", padding: "6px 0", borderTop: "1px solid var(--line)" }}>
      <span className="col" style={{ minWidth: 0 }}>
        <span className="text-sm" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.name}</span>
        <span className="text-xs muted">
          {[people, c.selected ? `${c.matched.toLocaleString("en-US")} in Crumb` : null].filter(Boolean).join(" · ")}
          {(error ?? c.error) && <span style={errStyle}> {error ?? c.error}</span>}
        </span>
      </span>
      <Switch
        on={on}
        label={`Filter by ${c.name}`}
        disabled={!canEdit || pending}
        onClick={() => {
          const next = !on;
          setOn(next);
          start(async () => {
            setError(null);
            const r = await attempt(setCohortSelected(c.id, next));
            if (!r.ok) { setOn(!next); setError(cohortError(r.error)); }
            else router.refresh();
          });
        }}
      />
    </li>
  );
}

export function AnalyticsConnection({ v, canEdit }: { v: AnalyticsView; canEdit: boolean }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const name = ANALYTICS_NAMES[v.provider];
  return (
    <div className="col gap-2">
      <p className="text-sm note" style={{ margin: 0 }}>
        Connected to {name} ({v.region === "eu" ? "EU" : "US"}){v.projectId ? <>, project <span className="mono">{v.projectId}</span></> : null}.
        {v.lastSynced ? <> Last synced {v.lastSynced}.</> : null}
        {v.error && <span style={errStyle}> {v.error}</span>}
      </p>
      {v.cohorts.length ? (
        <ul style={{ listStyle: "none", margin: 0, padding: 0 }} aria-label={`${name} cohorts`}>
          {v.cohorts.map(c => <CohortRow key={c.id} c={c} canEdit={canEdit} />)}
        </ul>
      ) : <p className="text-xs muted note" style={{ margin: 0 }}>No cohorts in {name} yet.</p>}
      {canEdit && (
        <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
          <Btn sm disabled={pending} icon={<Ic.chevR style={{ width: 11, height: 11 }} />}
            onClick={() => start(async () => { setError(null); const r = await syncCohortsNow(v.provider); if (!r.ok) setError(cohortError(r.error)); router.refresh(); })}>
            {pending ? "Syncing…" : "Sync now"}
          </Btn>
          <Btn sm variant="ghost" disabled={pending}
            onClick={async () => {
              if (!(await confirm({ title: `Disconnect ${name}?`, body: "Its cohorts leave the filters.", confirmLabel: "Disconnect", destructive: true }))) return;
              start(async () => { const r = await disconnectAnalytics(v.provider); if (!r.ok) setError(cohortError(r.error)); router.refresh(); });
            }}>
            Disconnect
          </Btn>
          {error && <span className="text-xs" style={errStyle}>{error}</span>}
        </div>
      )}
    </div>
  );
}
