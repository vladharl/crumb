"use client";

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { useTransition } from "@/lib/use-save";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Btn, Card, CardHead, Dropdown, Pill } from "@crumb/ui";
import { useConfirm } from "@/components/confirm";
import { useToast } from "@/components/toast";
import type { Dial, FixLimits } from "@/lib/fix/auto";
import type { Tally } from "@/lib/flow/run";
import { resumeFlow, saveFlow, type Result } from "../actions";
import { FilePick } from "./FilePick";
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
  { value: "ship", label: "Fix and ship, no approval" },
];
const upTo = (list: number[], one: string, many = `${one}s`) => [...new Set(list)].sort((a, b) => a - b).map((n) => ({ value: String(n), label: `Up to ${n} ${n === 1 ? one : many}` }));

const counts = (list: Array<[number, string]>) => list.filter(([n]) => n > 0).map(([n, t]) => `${n} ${t}`).join(", ");

// Everything about code fixes: the repository and its setup (`steps`), what a
// customer's bug may start when a rule picks it (lib/flow), and the team's own
// limits on it.
export function AutoFixCard({ view, canEdit, canStop, auto, upgrade, steps }: {
  view: AutoFixView; canEdit: boolean; canStop: boolean; steps: ReactNode;
  /** The plan lets rules start fixes. Without it teammates still start them, and `upgrade` says which plan does. */
  auto: boolean; upgrade: ReactNode;
}) {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const { repo, dial, rules, paused, tally } = view;
  // Ticks show at once and save one after the other, each with the whole list.
  const [never, setNever] = useState(view.limits.never);
  const saved = useRef(view.limits.never);
  const saves = useRef({ last: 0, open: 0 });
  useEffect(() => {
    saved.current = view.limits.never;
    if (saves.current.open === 0) setNever(view.limits.never);
  }, [view.limits.never]);
  const limits = { ...view.limits, never };
  const pickFiles = async (next: string[]) => {
    const n = ++saves.current.last;
    saves.current.open++;
    setNever(next);
    const r = await saveFlow({ dial, ...limits, never: next }).catch(() => ({ ok: false as const, error: "That didn't save. Try again." }));
    saves.current.open--;
    if (r.ok) saved.current = next;
    else toast.show({ message: r.error, tone: "error" });
    if (n !== saves.current.last) return;
    if (r.ok) router.refresh(); else setNever(saved.current);
  };

  const run = (fn: () => Promise<Result>, ok: string) => start(async () => {
    const r = await fn().catch(() => ({ ok: false as const, error: "That didn't save. Try again." }));
    toast.show(r.ok ? { message: ok } : { message: r.error, tone: "error" });
    if (r.ok) router.refresh();
  });
  const save = (next: Partial<FixLimits & { dial: Dial }>, ok = "Saved") => run(() => saveFlow({ dial, ...limits, ...next }), ok);
  // What stops a choice stays on the page: it is something to do on GitHub.
  const pick = async (next: Dial) => {
    setError(null);
    if (next === "ship" && !(await confirm({
      title: "Ship fixes without approval?",
      body: "A fix for a customer's bug goes live once your tests and the security scan pass. Nobody reads it first.",
      confirmLabel: "Ship without approval",
    }))) return;
    start(async () => {
      const r = await saveFlow({ dial: next, ...limits }).catch(() => ({ ok: false as const, error: "That didn't save. Try again." }));
      if (r.ok) { toast.show({ message: "Saved" }); router.refresh(); } else setError(r.error);
    });
  };
  const writes = dial === "draft" || dial === "ship";

  return (
    <Card id="auto-fix">
      <CardHead title="Code fixes" after={repo && auto && paused ? <Pill>Paused</Pill> : null} />
      <div className="card-body col gap-3">
        {!repo ? (
          <p className="text-sm muted" style={{ margin: 0 }}><Link href="/settings/integrations#github" style={{ color: "var(--ink)" }}>Connect GitHub</Link> and choose where new issues go.</p>
        ) : (
          <>
            {auto && paused && (
              <div className="row gap-3 center" role="alert" style={{ flexWrap: "wrap" }}>
                <span className="text-sm grow">{paused.of === 1 ? "The last fix went wrong while it shipped" : `${paused.bad} of the last ${paused.of} fixes failed or were turned down`}, so Crumb stopped.</span>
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
              {auto && <><span className="text-xs muted">Customers&apos; bugs</span>
              <div className="col gap-2">
                <Dropdown ariaLabel="Customers' bugs" value={dial} disabled={busy || !(canEdit || (canStop && dial !== "off"))}
                  options={canEdit ? DIAL_OPTIONS : DIAL_OPTIONS.slice(0, DIAL_OPTIONS.findIndex((o) => o.value === dial) + 1)}
                  onChange={(v) => { if (v !== dial) void pick(v as Dial); }} />
                {error && <p role="alert" className="text-xs" style={{ margin: 0, color: "var(--err-text)" }}>{error}</p>}
              </div>
              <span className="text-xs muted">Which ones</span>
              <span className="text-sm">
                {rules.length === 0 ? <span className="muted">No rule picks any yet. </span> : rules.length === 1 ? "Picked by the rule " : "Picked by the rules "}
                {rules.map((r, i) => (
                  <Fragment key={r.id}>{i > 0 && ", "}{canEdit ? <Link href={`/automation/rules/${r.id}`} style={{ color: "var(--ink)" }}>{r.name}</Link> : r.name}</Fragment>
                ))}
                {rules.length === 0 && canEdit && <Link href="/automation/rules/new" style={{ color: "var(--ink)" }}>Add rule</Link>}
              </span></>}
              {auto && writes && (
                <>
                  <span className="text-xs muted">Size of each fix</span>
                  <div className="row gap-2">
                    <Dropdown ariaLabel="Most changed lines" value={String(limits.lines)} disabled={!canEdit || busy}
                      options={upTo([2, 6, 10, 20, limits.lines], "line")} onChange={(v) => save({ lines: Number(v) })} />
                    <Dropdown ariaLabel="Most files" value={String(limits.files)} disabled={!canEdit || busy}
                      options={upTo([1, 2], "file")} onChange={(v) => save({ files: Number(v) })} />
                  </div>
                  <span className="text-xs muted">New fixes a day</span>
                  <Dropdown ariaLabel="Most fixes a day" value={String(limits.perDay)} disabled={!canEdit || busy}
                    options={upTo([1, 3, 5, 10, 20, limits.perDay], "fix", "fixes")} onChange={(v) => save({ perDay: Number(v) })} />
                  <span className="text-xs muted">Files it never changes</span>
                  <FilePick ariaLabel="Files it never changes" value={never} disabled={!canEdit} onChange={pickFiles} />
                </>
              )}
            </div>
          </>
        )}
        {upgrade}
        {tally.decided > 0 && (
          <p className="text-sm" style={{ margin: 0 }}>
            <span className="muted">30 days: </span>
            {counts([[tally.lanes.fix, "to auto-fix"], [tally.lanes.product, "to the product team"], [tally.lanes.person, "to a teammate"]])}. {tally.right} of {tally.decided} never moved by a teammate.
            {tally.drafts > 0 && <> Fixes: {counts([[tally.merged, "merged"], [tally.rejected, "turned down"], [tally.waiting, "open"], [tally.noChange, "without a change"]])}.</>}
          </p>
        )}
      </div>
    </Card>
  );
}
