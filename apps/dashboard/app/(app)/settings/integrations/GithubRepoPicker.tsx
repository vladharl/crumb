"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { GithubRepoScope } from "@crumb/db";
import { Btn } from "@crumb/ui";
import { MultiPick } from "@/components/MultiPick";
import { errorMessage } from "@/lib/action-error";
import type { ScopedRepo } from "@/lib/integrations/github-scope";
import { connectErrorMessage, isRedirectError } from "./connect-shared";
import { listGithubRepos, refreshGithubRepos, saveGithubRepos } from "./github-repo-actions";

const ALL = "all";
const message = (code: string) =>
  code === "provider_list_failed" ? "Couldn't load repositories from GitHub. Try again in a few minutes."
  : code === "too_many_repos" ? "Choose at most 500 repositories."
  : errorMessage(code);

// Which repositories of the GitHub account this workspace uses. The workspace
// that connected the account first can use all of them; one that joined later
// chooses from those its admin administers.
export function GithubRepoPicker({ scope }: { scope: GithubRepoScope | null }) {
  const router = useRouter();
  const limited = !!scope?.allowed;
  const [value, setValue] = useState<string[]>(scope ? scope.picked.map(r => String(r.id)) : [ALL]);
  const [options, setOptions] = useState<ScopedRepo[] | null>(scope?.allowed ?? null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const load = () => start(async () => {
    setError(null);
    const r = await listGithubRepos().catch(() => ({ ok: false as const, error: "provider_list_failed" }));
    if (r.ok) setOptions(r.repos); else setError(message(r.error));
  });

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

  const refresh = () => start(async () => {
    setError(null);
    try {
      setError(connectErrorMessage((await refreshGithubRepos()).error));
    } catch (e) {
      if (isRedirectError(e)) throw e;
      setError("Couldn't reach GitHub. Please try again.");
    }
  });

  return (
    <div className="col gap-2">
      <div className="field-label">Repositories</div>
      <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
        {options ? (
          <MultiPick
            ariaLabel="Repositories"
            none="Choose repositories"
            align="start"
            disabled={pending}
            value={value}
            onChange={change}
            options={[...(limited ? [] : [{ value: ALL, label: "All repositories" }]), ...options.map(r => ({ value: String(r.id), label: r.name }))]}
          />
        ) : (
          <>
            <span className="text-sm">{scope ? scope.picked.map(r => r.name).join(", ") || "None" : "All repositories"}</span>
            <Btn sm disabled={pending} onClick={load}>{pending ? "Loading…" : "Change"}</Btn>
          </>
        )}
        {limited && <Btn sm disabled={pending} onClick={refresh}>Update list</Btn>}
      </div>
      {error && <p role="alert" className="text-xs" style={{ margin: 0, color: "var(--err-text)" }}>{error}</p>}
    </div>
  );
}
