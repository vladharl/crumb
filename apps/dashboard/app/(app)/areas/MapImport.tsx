"use client";

import { useEffect, useMemo, useState } from "react";
import { useTransition } from "@/lib/use-save";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Dropdown } from "@crumb/ui";
import { parseMapText, type DraftTheme } from "@/lib/product-map-parse";
import { agentPrompt } from "@/lib/product-map-prompt";
import { useToast } from "@/components/toast";
import { importProductMap, listScanRepos, scanRepoForMap } from "./actions";
import s from "./editor.module.css";

export type ImportSource = "agent" | "scan";

const ERRORS: Record<string, string> = {
  forbidden: "Your role can't change the map.",
  ai_off: "Crumb AI is not on for this workspace.",
  no_github: "Connect GitHub first.",
  bad_repo: "That repository isn't in the GitHub connection.",
  repo_unreadable: "GitHub didn't share that repository's files. Check the app's repository access.",
  ai_cap_reached: "This month's AI limit is used up.",
  not_entitled: "Repo scans are part of Crumb Cloud.",
  no_result: "The scan found nothing to map. Try your own agent instead.",
  empty: "Nothing to import yet.",
  too_many: "That map has more than 400 rows.",
};

function Preview({ themes, warnings }: { themes: DraftTheme[]; warnings: string[] }) {
  return (
    <div className={s.preview} aria-live="polite">
      {themes.map((t) => (
        <div key={t.name} className={s.pTheme}>
          <strong>{t.name}</strong>
          <div className={s.chips}>{t.areas.map((a) => <span key={a.name} className={s.chip} title={a.evidence?.join("\n")}>{a.name}{a.subs?.length ? <span className="muted"> · {a.subs.map((x) => x.name).join(", ")}</span> : null}</span>)}</div>
        </div>
      ))}
      {!themes.length && !warnings.length && <span className="text-sm muted">The map shows here.</span>}
      {warnings.map((w) => <span key={w} className={s.warn}>{w}</span>)}
    </div>
  );
}

export function MapImport({ source, productName, hasMap, onDone }: { source: ImportSource; productName: string; hasMap: boolean; onDone?: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const [text, setText] = useState("");
  const [copied, setCopied] = useState(false);
  const [mode, setMode] = useState<"merge" | "replace">("merge");
  const [repos, setRepos] = useState<{ list: string[]; ai: boolean } | null>(null);
  const [repo, setRepo] = useState<string | null>(null);
  const [scanned, setScanned] = useState<{ themes: DraftTheme[]; warnings: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scanning, startScan] = useTransition();
  const [saving, startSave] = useTransition();
  const prompt = useMemo(() => agentPrompt(productName), [productName]);
  const parsed = useMemo(() => parseMapText(text), [text]);

  useEffect(() => {
    if (source !== "scan") return;
    listScanRepos().then((r) => {
      if (!r.ok) { setError(ERRORS[r.error] ?? r.error); return; }
      setRepos({ list: r.repos, ai: r.ai });
      setRepo(r.defaultRepo && r.repos.includes(r.defaultRepo) ? r.defaultRepo : r.repos[0] ?? null);
    });
  }, [source]);

  const draft = source === "scan" ? scanned : parsed.format === "empty" ? null : parsed;
  const areaCount = draft?.themes.reduce((n, t) => n + t.areas.length, 0) ?? 0;

  const copy = async () => {
    await navigator.clipboard.writeText(prompt);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const scan = () => startScan(async () => {
    if (!repo) return;
    setError(null);
    const r = await scanRepoForMap(repo);
    if (!r.ok) { setError(ERRORS[r.error] ?? r.error); return; }
    setScanned({ themes: r.themes, warnings: r.warnings });
  });

  const use = () => startSave(async () => {
    if (!draft?.themes.length) return;
    setError(null);
    const r = await importProductMap(draft.themes, hasMap ? mode : "replace", source === "scan" ? "scan" : "import");
    if (!r.ok) { setError(ERRORS[r.error] ?? r.error); return; }
    toast.show({ message: r.placed ? `Map saved. Crumb AI placed ${r.placed} request${r.placed === 1 ? "" : "s"}.` : "Map saved." });
    onDone?.();
    router.push("/areas");
    router.refresh();
  });

  return (
    <div className="col gap-4">
      <div className={s.import}>
        {source === "agent" ? (
          <div className="col gap-4">
            <div className={s.step}>
              <div className={s.stepHead}>
                <span className="text-sm"><strong>1.</strong> Give this prompt to your coding agent</span>
                <button type="button" className="btn sm" onClick={copy}>{copied ? "Copied" : "Copy prompt"}</button>
              </div>
              <pre className={s.prompt}>{prompt}</pre>
            </div>
            <div className={s.step}>
              <label className="text-sm" htmlFor="map-paste"><strong>2.</strong> Paste its answer</label>
              <textarea id="map-paste" className={s.paste} value={text} onChange={(e) => setText(e.target.value)}
                placeholder={"mindmap\n  root((Product))\n    Billing\n      Invoices"} spellCheck={false} />
            </div>
          </div>
        ) : (
          <div className={s.step}>
            {!repos && !error && <span className="text-sm muted">Loading repositories…</span>}
            {repos && !repos.ai && <span className="text-sm muted">Repo scans are part of Crumb Cloud. Your own agent works on every plan.</span>}
            {repos?.ai && repos.list.length === 0 && (
              <span className="text-sm">No repositories yet. <Link href="/settings/integrations">Connect GitHub</Link></span>
            )}
            {repos?.ai && repos.list.length > 0 && (
              <>
                <span className="text-sm">Crumb AI reads the file tree and README. It doesn&apos;t store your code.</span>
                <div className="row gap-2">
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <Dropdown ariaLabel="Repository" placeholder="Pick a repository" value={repo}
                      options={repos.list.map((r) => ({ value: r, label: r }))} onChange={(v) => { setRepo(v); setScanned(null); }} />
                  </div>
                  <button type="button" className="btn primary sm" onClick={scan} disabled={!repo || scanning}>{scanning ? "Scanning…" : "Scan"}</button>
                </div>
              </>
            )}
          </div>
        )}
        <Preview themes={draft?.themes ?? []} warnings={draft?.warnings ?? []} />
      </div>
      {error && <span className="text-sm" style={{ color: "var(--err-text)" }} role="alert">{error}</span>}
      <div className={s.actions}>
        {hasMap && (
          <div className="seg" role="radiogroup" aria-label="Import">
            <button type="button" role="radio" aria-checked={mode === "merge"} onClick={() => setMode("merge")}>Add to map</button>
            <button type="button" role="radio" aria-checked={mode === "replace"} onClick={() => setMode("replace")}>Replace map</button>
          </div>
        )}
        <button type="button" className="btn primary" onClick={use} disabled={!areaCount || saving}>
          {saving ? "Saving…" : areaCount ? `Use ${draft!.themes.length} areas, ${areaCount} sub-areas` : "Use this map"}
        </button>
      </div>
    </div>
  );
}
