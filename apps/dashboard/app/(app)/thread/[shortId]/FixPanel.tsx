"use client";

import { useEffect, useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Btn, Card, CardHead, Ic, Pill } from "@crumb/ui";
import { errorMessage } from "@/lib/action-error";
import { whyText } from "@/lib/fix/words";
import { decideFix, fixWithAi } from "./fix-actions";
import type { StartFix } from "@/lib/fix/run";

export type FixView = {
  status: "writing" | "held" | "testing" | "ready" | "shipping" | "shipped" | "people";
  why: string | null;
  detail: string | null;
  summary: string | null;
  diff: string | null;
  testDiff: string | null;
  changedLines: number | null;
  issueUrl: string | null;
  prUrl: string | null;
};

const PILL: Record<FixView["status"], string> = {
  writing: "Writing", held: "Ready to read", testing: "Testing", ready: "Ready to review", shipping: "Going live", shipped: "Live", people: "Needs a person",
};
const POLL_MS = 6000;

// "Fix with AI" on a request (lib/fix/run.ts): one button, then where the
// change is, the change itself, and the link to review it on GitHub.
export function FixPanel({ itemShortId, fix, merged, turnedDown }: { itemShortId: string; fix: FixView | null; merged: boolean; turnedDown: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const running = fix?.status === "writing" || fix?.status === "testing" || fix?.status === "shipping";

  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => { if (!document.hidden) router.refresh(); }, POLL_MS);
    return () => clearInterval(t);
  }, [running, router]);

  const go = (ask: () => Promise<StartFix> = () => fixWithAi(itemShortId)) => start(async () => {
    setError(null);
    const r = await ask().catch(() => ({ ok: false as const, error: "failed" }));
    if (r.ok) router.refresh(); else setError(r.error);
  });

  const button = (label: string, primary: boolean) => (
    <Btn sm variant={primary ? "primary" : undefined} icon={<Ic.sparkle style={{ width: 11, height: 11 }} />} disabled={pending} onClick={() => go()}>
      {pending ? "Starting…" : label}
    </Btn>
  );

  return (
    <Card>
      <CardHead title="Fix with AI" after={fix ? <Pill solid={(fix.status === "ready" && !turnedDown) || fix.status === "held" || fix.status === "shipped"}>{fix.status !== "ready" ? PILL[fix.status] : merged ? "Merged" : turnedDown ? "Turned down" : PILL.ready}</Pill> : null} />
      <div className="card-body col gap-2">
        <div aria-live="polite" className="col gap-2">
          {!fix && <p className="text-sm muted" style={{ margin: 0, lineHeight: 1.55 }}>Small bugs only. You review the pull request.</p>}
          {fix?.status === "writing" && <p className="text-sm muted" style={{ margin: 0 }}>Reading the code…</p>}
          {fix?.status === "people" && (
            <p className="text-sm" style={{ margin: 0, lineHeight: 1.55 }}>
              {whyText(fix.why)}.{fix.detail && fix.why !== "too_big" ? <span className="muted"> {fix.detail}</span> : null}
            </p>
          )}
          {fix?.summary && <p className="text-sm" style={{ margin: 0, lineHeight: 1.55 }}>{fix.summary}</p>}
        </div>
        {fix?.status === "held" && <p className="text-sm muted" style={{ margin: 0, lineHeight: 1.55 }}>The repository is public. Read the change before everyone can.</p>}
        {fix?.diff && <Diff key={fix.status === "held" ? "read" : "seen"} diff={fix.diff} label={`See the change (${fix.changedLines ?? 0} lines)`} open={fix.status === "held"} />}
        {fix?.testDiff && <Diff diff={fix.testDiff} label="See its test" />}
        {error && (
          <p role="alert" className="text-xs" style={{ margin: 0, color: "var(--err-text)" }}>
            {errorMessage(error)}{" "}
            {(error === "no_fix_workflow" || error === "no_fix_repo" || error === "unprotected_main" || error.startsWith("fix_workflow_")) && <Link href={error === "no_fix_repo" ? "/settings/integrations#github" : "/automation/auto-fix"} style={{ color: "inherit" }}>Set it up</Link>}
          </p>
        )}
        <div className="row gap-2" style={{ flexWrap: "wrap" }}>
          {!fix && button("Write a fix", true)}
          {fix?.status === "held" && <Btn sm variant="primary" disabled={pending} onClick={() => go(() => decideFix(itemShortId, true))}>Open pull request</Btn>}
          {fix?.status === "held" && <Btn sm disabled={pending} onClick={() => go(() => decideFix(itemShortId, false))}>Turn down</Btn>}
          {fix?.prUrl && <a className="btn primary sm" href={fix.prUrl} target="_blank" rel="noreferrer">{merged || turnedDown || fix.status !== "ready" ? "See pull request" : "Review pull request"}</a>}
          {fix && !fix.prUrl && fix.issueUrl && <a className="btn sm" href={fix.issueUrl} target="_blank" rel="noreferrer">See on GitHub</a>}
          {fix?.status === "people" && button("Try again", false)}
        </div>
      </div>
    </Card>
  );
}

function Diff({ diff, label, open }: { diff: string; label: string; open?: boolean }) {
  return (
    <details open={open}>
      <summary className="text-xs" style={{ cursor: "pointer", color: "var(--ink)" }}>{label}</summary>
      <pre className="code" style={{ margin: "8px 0 0", overflowX: "auto", whiteSpace: "pre", fontSize: 11 }}>
        {diff.split("\n").filter((l) => !/^(diff --git|---) /.test(l)).map((l, i) => (
          <div key={i} style={l.startsWith("+++ ") || l.startsWith("@@") ? { opacity: 0.65 } : l.startsWith("+") ? { background: "color-mix(in srgb, #2da44e 18%, transparent)" } : l.startsWith("-") ? { background: "color-mix(in srgb, #cf222e 16%, transparent)" } : undefined}>
            {l.startsWith("+++ b/") ? l.slice(6) : l.startsWith("@@") ? "…" : l || " "}
          </div>
        ))}
      </pre>
    </details>
  );
}
