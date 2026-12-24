"use client";

import { useEffect, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { GithubRepoScope } from "@crumb/db";
import { Btn, Dropdown } from "@crumb/ui";
import { MultiPick } from "@/components/MultiPick";
import { errorMessage } from "@/lib/action-error";
import { updateProviderDefault } from "@/app/(app)/thread/[shortId]/actions";
import type { ScopedRepo } from "@/lib/integrations/github-scope";
import { connectErrorMessage, isRedirectError } from "./connect-shared";
import { listGithubRepos, refreshGithubRepos, saveGithubRepos } from "./github-repo-actions";

const ALL = "all";
const message = (code: string) =>
  code === "provider_list_failed" ? "Couldn't load repositories from GitHub. Try again in a few minutes."
  : code === "too_many_repos" ? "Choose at most 500 repositories."
  : code === "repo_not_found" ? "GitHub no longer lists that repository. Choose another."
  : errorMessage(code);

// Which repositories of the GitHub account this workspace uses, and the one new
// issues start in. The workspace that connected the account first can use all of
// them; one that joined later chooses from those its admin administers.
// `children` are the card's other buttons, so everything sits in one row.
export function GithubRepoPicker({ scope, defaultRepo, children }: {
  scope: GithubRepoScope | null;
  defaultRepo: string | null;
  children?: ReactNode;
}) {
  const router = useRouter();
  const limited = !!scope?.allowed;
  const [value, setValue] = useState<string[]>(scope ? scope.picked.map(r => String(r.id)) : [ALL]);
  // Null until a menu opens: GitHub isn't asked on every visit to the page.
  const [loaded, setLoaded] = useState<ScopedRepo[] | null>(scope?.allowed ?? null);
  const [loading, setLoading] = useState(false);
  const [target, setTarget] = useState(defaultRepo);
  useEffect(() => setTarget(defaultRepo), [defaultRepo]);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const load = async () => {
    if (loaded || loading) return;
    setError(null);
    setLoading(true);
    const r = await listGithubRepos().catch(() => ({ ok: false as const, error: "provider_list_failed" }));
    if (r.ok) setLoaded(r.repos); else setError(message(r.error));
    setLoading(false);
  };

  const change = (next: string[]) => {
    // "All" and single repositories take turns.
    const all = next.includes(ALL) && !value.includes(ALL);
    const picked = all ? [ALL] : next.filter(v => v !== ALL);
    const before = value;
    setValue(picked);
    setError(null);
    start(async () => {
      const r = await saveGithubRepos(all ? null : picked.map(Number)).catch(() => ({ ok: false as const, error: "failed" }));
      if (r.ok) router.refresh();
      else { setValue(before); setError(message(r.error)); }
    });
  };

  const changeTarget = (repo: string) => {
    if (repo === target) return;
    const before = target;
    setTarget(repo);
    setError(null);
    start(async () => {
      const r = await updateProviderDefault("github", repo).catch(() => ({ ok: false as const, error: "failed" }));
      if (r.ok) router.refresh();
      else { setTarget(before); setError(message(r.error)); }
    });
  };

  const refresh = () => start(async () => {
    setError(null);
    try {
      setError(connectErrorMessage((await refreshGithubRepos()).error));
    } catch (e) {
      if (isRedirectError(e)) throw e;
      setError("Couldn't reach GitHub. Please try again.");
    }
  });

  const repos = loaded ?? scope?.picked ?? [];
  const targets = scope ? scope.picked.map(r => r.name) : loaded?.map(r => r.name) ?? (target ? [target] : []);
  // One repository that is already the default leaves nothing to choose.
  const pickTarget = !scope || scope.picked.length > 1 || (scope.picked.length === 1 && target !== scope.picked[0]!.name);

  return (
    <div className="col gap-2">
      <div className="row gap-2" style={{ flexWrap: "wrap", alignItems: "flex-end" }}>
        <div className="col gap-1" style={{ minWidth: 0 }}>
          <div className="field-label">Repositories</div>
          <MultiPick
            ariaLabel="Repositories"
            none="Choose repositories"
            align="start"
            disabled={pending}
            value={value}
            onChange={change}
            onOpen={load}
            loading={loading}
            options={[...(limited ? [] : [{ value: ALL, label: "All repositories" }]), ...repos.map(r => ({ value: String(r.id), label: r.name }))]}
          />
        </div>
        {pickTarget && (
          <div className="col gap-1" style={{ minWidth: 0 }}>
            <div className="field-label">New issues go to</div>
            <Dropdown
              ariaLabel="New issues go to"
              placeholder="Choose a repository"
              disabled={pending}
              value={target}
              onChange={changeTarget}
              onOpen={scope ? undefined : load}
              loading={!scope && loading}
              searchable={targets.length > 8}
              options={targets.map(r => ({ value: r, label: r }))}
            />
          </div>
        )}
        <div className="row gap-2 center" style={{ minHeight: 34 }}>
          {limited && <Btn sm disabled={pending} onClick={refresh}>Update list</Btn>}
          {children}
        </div>
      </div>
      {error && <p role="alert" className="text-xs" style={{ margin: 0, color: "var(--err-text)" }}>{error}</p>}
    </div>
  );
}
