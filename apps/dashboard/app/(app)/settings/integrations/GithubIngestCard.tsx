"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { Card, CardHead, Dropdown, Switch } from "@crumb/ui";
import { MultiPick } from "@/components/MultiPick";
import { errorMessage } from "@/lib/action-error";
import type { GithubIngest } from "@/lib/integrations/github-ingest-config";
import { listIngestRepos, saveGithubIngest } from "./github-ingest-actions";

const READ = [
  { value: "both", label: "Issues and discussions" },
  { value: "issues", label: "Issues only" },
  { value: "discussions", label: "Discussions only" },
];

// Settings, Connections: which repositories' issues and discussions come into
// the inbox, and whether Crumb labels and comments on them as status moves.
export function GithubIngestCard({ initial, account }: { initial: GithubIngest; account: string | null }) {
  const [repos, setRepos] = useState(initial.repos);
  const [options, setOptions] = useState<string[] | null>(initial.repos.length ? initial.repos : null);
  const [read, setRead] = useState<"both" | "issues" | "discussions">(
    initial.issues && initial.discussions ? "both" : initial.issues ? "issues" : "discussions");
  const [label, setLabel] = useState(initial.label ?? "");
  const [writeBack, setWriteBack] = useState(initial.writeBack);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();

  const load = () => start(async () => {
    const r = await listIngestRepos();
    if (r.ok) setOptions([...new Set([...r.repos, ...repos])]);
    else setError(r.error);
  });

  const save = (patch: Partial<{ repos: string[]; read: typeof read; label: string; writeBack: boolean }>) => {
    const next = { repos, read, label, writeBack, ...patch };
    setError(null); setSaved(false);
    start(async () => {
      const r = await saveGithubIngest(next);
      if (r.ok) setSaved(true); else setError(errorMessage(r.error));
    });
  };

  return (
    <Card id="github-community">
      <CardHead title="GitHub community" />
      <div className="card-body col gap-4">
        <p className="text-sm note">
          New issues and discussions from people outside your team come into the inbox, matched against what&apos;s already there.
        </p>
        <div className="col gap-2">
          <div className="field-label">Repositories</div>
          {options ? (
            <MultiPick
              ariaLabel="Repositories"
              none="None, ingest is off"
              disabled={pending}
              value={repos}
              onChange={next => { setRepos(next); save({ repos: next }); }}
              options={options.map(r => ({ value: r, label: r }))}
            />
          ) : (
            <button className="btn sm" disabled={pending} onClick={load} style={{ alignSelf: "flex-start" }}>
              {pending ? "Loading…" : `Choose repositories on ${account ?? "GitHub"}`}
            </button>
          )}
        </div>
        <div className="row gap-4" style={{ flexWrap: "wrap", alignItems: "flex-end" }}>
          <div className="col gap-2">
            <div className="field-label">Read</div>
            <Dropdown ariaLabel="Read" value={read} disabled={pending} options={READ}
              onChange={v => { const r = v as typeof read; setRead(r); save({ read: r }); }} />
          </div>
          <div className="col gap-2" style={{ flex: "1 1 200px", minWidth: 0 }}>
            <label className="field-label" htmlFor="gh-label">Only issues labeled</label>
            <input id="gh-label" className="input" placeholder="Any label" value={label} maxLength={50}
              onChange={e => setLabel(e.target.value)} onBlur={() => label !== (initial.label ?? "") && save({ label })} />
          </div>
        </div>
        <label className="row gap-3 center" style={{ cursor: "pointer", opacity: pending ? 0.55 : 1 }}>
          <Switch on={writeBack} onClick={() => { if (pending) return; setWriteBack(!writeBack); save({ writeBack: !writeBack }); }} />
          <span className="col gap-1">
            <span className="text-sm fw-med">Label and comment on GitHub when status moves</span>
            <span className="text-xs muted">Planned, in progress, shipped and won&apos;t do, posted by the Crumb app.</span>
          </span>
        </label>
        {error && <p role="alert" className="text-sm" style={{ margin: 0, color: "var(--err-text)" }}>{error}</p>}
        {saved && !error && <p role="status" className="text-xs muted" style={{ margin: 0 }}>Saved.</p>}
      </div>
    </Card>
  );
}
