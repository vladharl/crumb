"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Btn, Card, CardHead, Dropdown, Pill } from "@crumb/ui";
import { useToast } from "@/components/toast";
import type { Dial, FixLimits } from "@/lib/fix/auto";
import { LANE_LABEL, LANES, type Lane } from "@/lib/flow/decide";
import type { Preview, Tally } from "@/lib/flow/run";
import { stopText } from "@/lib/flow/words";
import { resumeFlow, saveFlow, tryRules, type Result } from "./actions";

export type AutoFixView = {
  repo: string | null;
  dial: Dial;
  limits: FixLimits;
  paused: { at: string; bad: number; of: number } | null;
  tally: Tally;
};

const DIAL_OPTIONS: Array<{ value: Dial; label: string }> = [
  { value: "off", label: "Off" },
  { value: "watch", label: "Watch only" },
  { value: "draft", label: "Write drafts for review" },
];
const nums = (list: number[], one: string, many: string) => list.map((n) => ({ value: String(n), label: `${n} ${n === 1 ? one : many}` }));

const counts = (list: Array<[number, string]>) => list.filter(([n]) => n > 0).map(([n, t]) => `${n} ${t}`).join(", ");

// What a rule that says "Auto-fix" may start (lib/flow), with the team's own
// limits. Nothing here can let a real customer's report ship without review.
export function AutoFixCard({ view, canEdit, canStop }: { view: AutoFixView; canEdit: boolean; canStop: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, start] = useTransition();
  const [never, setNever] = useState(view.limits.never.join(", "));
  const { repo, dial, limits, paused, tally } = view;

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
      <CardHead title="Auto-fix" after={repo && paused ? <Pill>Paused</Pill> : null} />
      <div className="card-body col gap-3">
        {!repo ? (
          <p className="text-sm muted" style={{ margin: 0 }}><Link href="/settings/integrations#github" style={{ color: "var(--ink)" }}>Connect GitHub</Link> and pick a default repository.</p>
        ) : (
          <>
            {paused && (
              <div className="row gap-3 center" role="alert" style={{ flexWrap: "wrap" }}>
                <span className="text-sm grow">{paused.bad} of the last {paused.of} fixes failed or were turned down, so Crumb stopped.</span>
                {canEdit && <Btn sm variant="primary" disabled={busy} onClick={() => run(resumeFlow, "Auto-fix is back on")}>Turn back on</Btn>}
              </div>
            )}
            <div className="wf-grid">
              <span className="text-xs muted">Reports a rule sends here</span>
              <Dropdown ariaLabel="Auto-fix" value={dial} disabled={busy || !(canEdit || (canStop && dial !== "off"))}
                options={canEdit ? DIAL_OPTIONS : DIAL_OPTIONS.slice(0, DIAL_OPTIONS.findIndex((o) => o.value === dial) + 1)}
                onChange={(v) => { if (v !== dial) save({ dial: v as Dial }); }} />
              {dial !== "off" && (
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

// "Try on past requests": the saved rules on what already came in.
export function TryRules() {
  const toast = useToast();
  const [busy, start] = useTransition();
  const [p, setP] = useState<Preview | null>(null);
  const [lane, setLane] = useState<Lane | "all">("all");
  const go = () => start(async () => {
    const r = await tryRules().catch(() => ({ ok: false as const, error: "That didn't work. Try again." }));
    if (r.ok) setP(r.preview); else toast.show({ message: r.error, tone: "error" });
  });
  if (!p) return <div><Btn sm onClick={go} disabled={busy}>{busy ? "Trying…" : "Try on past requests"}</Btn></div>;
  const rows = p.rows.filter((r) => lane === "all" || r.lane === lane);
  return (
    <div className="wf-form col gap-2" aria-live="polite">
      <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
        <Dropdown ariaLabel="Show" value={lane} onChange={(v) => setLane(v as Lane | "all")}
          options={[{ value: "all", label: `All ${p.total}` }, ...LANES.map((l) => ({ value: l, label: `${LANE_LABEL[l]}: ${p.lanes[l]}` }))]} />
        <span className="row gap-1" style={{ marginLeft: "auto" }}>
          <Btn sm variant="ghost" onClick={go} disabled={busy}>Try again</Btn>
          <Btn sm variant="ghost" onClick={() => setP(null)}>Close</Btn>
        </span>
      </div>
      <div className="col" style={{ maxHeight: 340, overflowY: "auto" }}>
        {rows.length === 0 && <p className="text-sm muted" style={{ margin: 0 }}>None of the newest {p.rows.length}.</p>}
        {rows.map((r) => (
          <div key={r.shortId} className="row gap-3 center wf-row">
            <div className="col grow" style={{ minWidth: 0 }}>
              <Link href={`/thread/${r.shortId}`} className="text-sm truncate" style={{ color: "inherit" }}>{r.title}</Link>
              <span className="text-xs muted">{r.stopped ? stopText(r.stopped) : r.rule ?? "No rule matched"}</span>
            </div>
            <Pill>{LANE_LABEL[r.lane]}</Pill>
          </div>
        ))}
      </div>
    </div>
  );
}
