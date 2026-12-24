"use client";

import { Fragment, useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Btn, Card, CardHead, Dropdown, Pill } from "@crumb/ui";
import { useToast } from "@/components/toast";
import type { Dial, FixLimits } from "@/lib/fix/auto";
import type { Tally } from "@/lib/flow/run";
import { resumeFlow, saveFlow, type Result } from "../actions";
import s from "./auto-fix.module.css";

export type AutoFixView = {
  repo: string | null;
  dial: Dial;
  // The rules that send bugs to a fix, by name.
  rules: Array<{ id: string; name: string }>;
  limits: FixLimits;
  paused: { at: string; bad: number; of: number } | null;
  tally: Tally;
};

const DIAL_OPTIONS: Array<{ value: Dial; label: string }> = [
  { value: "off", label: "Don't fix" },
  { value: "watch", label: "Only mark the ones it would fix" },
  { value: "draft", label: "Write a fix, a teammate approves" },
];
const nums = (list: number[], one: string, many: string) => list.map((n) => ({ value: String(n), label: `${n} ${n === 1 ? one : many}` }));

const counts = (list: Array<[number, string]>) => list.filter(([n]) => n > 0).map(([n, t]) => `${n} ${t}`).join(", ");

// Everything about code fixes: the repository and its setup (`steps`), what a
// customer's bug may start when a rule picks it (lib/flow), the test
// customer's (`test`), and the team's own limits on both. Nothing here can let
// a real customer's report ship without review.
export function AutoFixCard({ view, canEdit, canStop, steps, test, testOn }: {
  view: AutoFixView; canEdit: boolean; canStop: boolean; steps: ReactNode; test: ReactNode; testOn: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [busy, start] = useTransition();
  const [never, setNever] = useState(view.limits.never.join(", "));
  const { repo, dial, rules, limits, paused, tally } = view;

  const run = (fn: () => Promise<Result>, ok: string) => start(async () => {
    const r = await fn().catch(() => ({ ok: false as const, error: "That didn't save. Try again." }));
    toast.show(r.ok ? { message: ok } : { message: r.error, tone: "error" });
    if (r.ok) router.refresh();
  });
  const save = (next: Partial<FixLimits & { dial: Dial }>, ok = "Saved") => run(() => saveFlow({ dial, ...limits, ...next }), ok);
  const split = (s: string) => s.split(/[,\n]/).map((p) => p.trim()).filter(Boolean);
  const dirty = split(never).join() !== limits.never.join();

  return (
    <Card id="auto-fix">
      <CardHead title="Code fixes" after={repo && paused ? <Pill>Paused</Pill> : null} />
      <div className="card-body col gap-3">
        {!repo ? (
          <p className="text-sm muted" style={{ margin: 0 }}><Link href="/settings/integrations#github" style={{ color: "var(--ink)" }}>Connect GitHub</Link> and choose where new issues go.</p>
        ) : (
          <>
            {paused && (
              <div className="row gap-3 center" role="alert" style={{ flexWrap: "wrap" }}>
                <span className="text-sm grow">{paused.bad} of the last {paused.of} fixes failed or were turned down, so Crumb stopped.</span>
                {canEdit && <Btn sm variant="primary" disabled={busy} onClick={() => run(resumeFlow, "Auto-fix is back on")}>Turn back on</Btn>}
              </div>
            )}
            <div className={`wf-grid ${s.grid}`}>
              <span className={`text-xs muted ${s.top}`}>Repository</span>
              <div className="col gap-2">
                <span className={s.repo}>
                  <span className="mono">{repo}</span>
                  {canEdit && <Link href="/settings/integrations#github" className="text-xs" style={{ color: "var(--ink)" }}>Change</Link>}
                </span>
                {steps}
              </div>
              <span className="text-xs muted">Customers&apos; bugs</span>
              <Dropdown ariaLabel="Customers' bugs" value={dial} disabled={busy || !(canEdit || (canStop && dial !== "off"))}
                options={canEdit ? DIAL_OPTIONS : DIAL_OPTIONS.slice(0, DIAL_OPTIONS.findIndex((o) => o.value === dial) + 1)}
                onChange={(v) => { if (v !== dial) save({ dial: v as Dial }); }} />
              <span className="text-xs muted">Which ones</span>
              <span className="text-sm">
                {rules.length === 0 ? <span className="muted">No rule picks any yet. </span> : rules.length === 1 ? "Picked by the rule " : "Picked by the rules "}
                {rules.map((r, i) => (
                  <Fragment key={r.id}>{i > 0 && ", "}{canEdit ? <Link href={`/automation/rules/${r.id}`} style={{ color: "var(--ink)" }}>{r.name}</Link> : r.name}</Fragment>
                ))}
                {rules.length === 0 && canEdit && <Link href="/automation/rules/new" style={{ color: "var(--ink)" }}>Add rule</Link>}
              </span>
              {test}
              {(dial !== "off" || testOn) && (
                <>
                  <span className="text-xs muted">Largest change</span>
                  <div className="row gap-2">
                    <Dropdown ariaLabel="Most changed lines" value={String(limits.lines)} disabled={!canEdit || busy}
                      options={nums([...new Set([2, 6, 10, 20, limits.lines])].sort((a, b) => a - b), "line", "lines")} onChange={(v) => save({ lines: Number(v) })} />
                    <Dropdown ariaLabel="Most files" value={String(limits.files)} disabled={!canEdit || busy}
                      options={nums([1, 2], "file", "files")} onChange={(v) => save({ files: Number(v) })} />
                  </div>
                  <span className="text-xs muted">Most a day</span>
                  <Dropdown ariaLabel="Most fixes a day" value={String(limits.perDay)} disabled={!canEdit || busy}
                    options={nums([...new Set([1, 3, 5, 10, 20, limits.perDay])].sort((a, b) => a - b), "fix", "fixes")} onChange={(v) => save({ perDay: Number(v) })} />
                  <label className="text-xs muted" htmlFor="af-never">Never touch</label>
                  <form className="row gap-2" onSubmit={(e) => { e.preventDefault(); save({ never: split(never) }); }}>
                    <input id="af-never" className="input mono" style={{ flex: 1, minWidth: 0 }} value={never} disabled={!canEdit} placeholder="src/pricing, app/tax.ts" onChange={(e) => setNever(e.target.value)} />
                    {canEdit && dirty && <Btn sm type="submit" disabled={busy}>Save</Btn>}
                  </form>
                </>
              )}
            </div>
          </>
        )}
        {tally.decided > 0 && (
          <p className="text-sm" style={{ margin: 0 }}>
            <span className="muted">30 days: </span>
            {counts([[tally.lanes.fix, "to auto-fix"], [tally.lanes.product, "to product"], [tally.lanes.person, "to a person"]])}. {tally.right} of {tally.decided} never moved by a teammate.
            {tally.drafts > 0 && <> Fixes: {counts([[tally.merged, "merged"], [tally.rejected, "turned down"], [tally.waiting, "open"], [tally.noChange, "without a change"]])}.</>}
          </p>
        )}
      </div>
    </Card>
  );
}
