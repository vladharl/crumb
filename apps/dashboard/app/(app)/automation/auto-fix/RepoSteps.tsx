"use client";

import { useState, type ReactNode } from "react";
import { Btn, Ic } from "@crumb/ui";
import { errorMessage } from "@/lib/action-error";
import type { Dial } from "@/lib/fix/auto";
import type { RepoSetup } from "@/lib/fix/repo";
import s from "./auto-fix.module.css";

// What the repository needs before a fix can start there, with a tick on what
// Crumb sees is done. Crumb can't change code or settings on GitHub, so a
// person does each step once. `setup` null: GitHub didn't answer.
export function RepoSteps({ repo, setup, dial }: { repo: string; setup: RepoSetup | null; dial: Dial }) {
  const [copied, setCopied] = useState<"" | "ok" | "no">("");
  const copy = async () => {
    try {
      const text = await (await fetch("/crumb-fix.yml")).text();
      await navigator.clipboard.writeText(text);
      setCopied("ok");
    } catch { setCopied("no"); }
  };
  if (!setup) return <p className="text-sm muted" role="alert" style={{ margin: 0 }}>Crumb couldn&apos;t check the setup. {errorMessage("fix_github")}</p>;
  const { approvals } = setup;
  const ship = dial === "ship";
  // Only where a teammate approves each fix must the branch ask for it.
  const approve = dial === "draft";
  const safe = setup.checked && approvals !== null && (!approve || approvals > 0);
  const hasRules = setup.checked || approvals !== null;
  // Chosen before the branch asked for one: fixes wait for it again.
  const waits = ship && !!approvals && <p className="text-xs muted" style={{ margin: 0 }}>{errorMessage("needs_approval")}</p>;
  if (setup.workflow === "ok" && safe && setup.actions && (!ship || waits || setup.shipped)) {
    return <><p className={`${s.ready} text-sm`}><Ic.check style={{ width: 13, height: 13 }} aria-hidden="true" /> Ready for fixes</p>{waits}</>;
  }
  const on = `https://github.com/${repo}`;
  const old = setup.workflow !== "ok" && setup.workflow !== "missing";
  return (
    <>
      <ol className={s.steps}>
        <Step n={1} done={setup.workflow === "ok"} title="Add Crumb's workflow file"
          note={old ? errorMessage(`fix_workflow_${setup.workflow}`) : "Put your test command under “Test”."}>
          <Btn sm icon={<Ic.copy style={{ width: 11, height: 11 }} />} onClick={copy}>{copied === "ok" ? "Copied" : "Copy file"}</Btn>
          <Out href={old ? `${on}/edit/HEAD/.github/workflows/crumb-fix.yml` : `${on}/new/HEAD?filename=.github/workflows/crumb-fix.yml`}>{old ? "Edit on GitHub" : "Add on GitHub"}</Out>
          {copied === "no" && <a className="text-xs" href="/crumb-fix.yml" target="_blank" rel="noreferrer">Open the file to copy it</a>}
        </Step>
        <Step n={2} done={setup.actions} title="Let GitHub Actions create pull requests"
          note="Crumb can't see this setting. It gets its tick after the first pull request.">
          <Out href={`${on}/settings/actions`}>Open on GitHub</Out>
        </Step>
        <Step n={3} done={safe} title="Protect the default branch"
          note={approve && setup.checked && approvals === 0 ? "Its ruleset asks for no approval. Set it to one, so a teammate approves each fix."
            : `Its ruleset must require a pull request${approve ? " with one approval," : ""} and a status check.`}>
          <Out href={`${on}/settings/rules${hasRules ? "" : "/new?target=branch"}`}>{hasRules ? "Open on GitHub" : "Add on GitHub"}</Out>
        </Step>
        {ship && !waits && (
          <Step n={4} done={setup.shipped} title="Let fixes ship"
            note="In the repository's variables, set CRUMB_SHIP to true. Crumb can't see it, so the tick comes after the first shipped fix.">
            <Out href={`${on}/settings/variables/actions`}>Open on GitHub</Out>
          </Step>
        )}
      </ol>
      {waits}
    </>
  );
}

const Out = ({ href, children }: { href: string; children: ReactNode }) => <a className="btn sm" href={href} target="_blank" rel="noreferrer">{children}</a>;

function Step({ n, done, title, note, children }: { n: number; done: boolean; title: string; note?: string; children: ReactNode }) {
  return (
    <li className={s.step}>
      <span className={done ? s.tick : s.num}>{done ? <Ic.check role="img" aria-label="Done" style={{ width: 11, height: 11 }} /> : n}</span>
      <div className="col gap-1" style={{ minWidth: 0 }}>
        <span className={`text-sm ${done ? "muted" : ""}`}>{title}</span>
        {!done && note && <span className="text-xs muted">{note}</span>}
        {!done && <div className="row gap-2 center" style={{ flexWrap: "wrap", marginTop: 4 }}>{children}</div>}
      </div>
    </li>
  );
}
