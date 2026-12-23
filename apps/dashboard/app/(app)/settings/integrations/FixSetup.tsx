"use client";

import { useState } from "react";
import { Btn, Ic } from "@crumb/ui";

// GitHub card, admins: put the workflow that tests AI-written fixes into the
// default repository. Crumb can't write code there, so a person adds it once.
export function FixSetup({ repo }: { repo: string }) {
  const [copied, setCopied] = useState<"" | "ok" | "no">("");
  const copy = async () => {
    try {
      const text = await (await fetch("/crumb-fix.yml")).text();
      await navigator.clipboard.writeText(text);
      setCopied("ok");
    } catch { setCopied("no"); }
  };
  return (
    <details>
      <summary className="text-xs" style={{ cursor: "pointer", color: "var(--ink)" }}>Fix with AI: set up {repo}</summary>
      <ol className="text-xs muted" style={{ margin: "8px 0 10px", paddingLeft: 18, lineHeight: 1.6 }}>
        <li>Copy the workflow and add it to the repository. Put your test command under &ldquo;Test&rdquo;.</li>
        <li>On GitHub, under Settings, Actions, General, allow GitHub Actions to create pull requests.</li>
        <li>Add a ruleset for the default branch: require a pull request with one approval, and a status check.</li>
      </ol>
      <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
        <Btn sm icon={<Ic.copy style={{ width: 11, height: 11 }} />} onClick={copy}>{copied === "ok" ? "Copied" : "Copy workflow"}</Btn>
        <a className="btn sm" href={`https://github.com/${repo}/new/HEAD?filename=.github/workflows/crumb-fix.yml`} target="_blank" rel="noreferrer">Add file on GitHub</a>
        <a className="btn sm" href={`https://github.com/${repo}/settings/actions`} target="_blank" rel="noreferrer">Actions settings</a>
        <a className="btn sm" href={`https://github.com/${repo}/settings/rules/new?target=branch`} target="_blank" rel="noreferrer">Add ruleset</a>
        {copied === "no" && <a className="text-xs" href="/crumb-fix.yml" target="_blank" rel="noreferrer">Open the workflow to copy it</a>}
      </div>
    </details>
  );
}
