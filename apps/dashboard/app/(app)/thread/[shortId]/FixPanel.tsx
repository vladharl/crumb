"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Btn, Card, CardHead, Ic, Pill } from "@crumb/ui";
import { errorMessage } from "@/lib/action-error";
import { whyText } from "@/lib/fix/words";
import { fixWithAi } from "./fix-actions";

export type FixView = {
  status: "writing" | "testing" | "ready" | "shipping" | "shipped" | "people";
  why: string | null;
  detail: string | null;
  summary: string | null;
  diff: string | null;
  changedLines: number | null;
  issueUrl: string | null;
  prUrl: string | null;
};

const PILL: Record<FixView["status"], string> = {
  writing: "Writing", testing: "Testing", ready: "Ready to review", shipping: "Going live", shipped: "Live", people: "Needs a person",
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

  const go = () => start(async () => {
    setError(null);
    const r = await fixWithAi(itemShortId).catch(() => ({ ok: false as const, error: "failed" }));
    if (r.ok) router.refresh(); else setError(r.error);
  });

  const button = (label: string, primary: boolean) => (
    <Btn sm variant={primary ? "primary" : undefined} icon={<Ic.sparkle style={{ width: 11, height: 11 }} />} disabled={pending} onClick={go}>
      {pending ? "Starting…" : label}
    </Btn>
  );

  return (
    <Card>
      <CardHead title="Fix with AI" after={fix ? <Pill solid={(fix.status === "ready" && !turnedDown) || fix.status === "shipped"}>{fix.status !== "ready" ? PILL[fix.status] : merged ? "Merged" : turnedDown ? "Turned down" : PILL.ready}</Pill> : null} />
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
        {fix?.diff && <Diff diff={fix.diff} lines={fix.changedLines ?? 0} />}
        {error && (
          <p role="alert" className="text-xs" style={{ margin: 0, color: "var(--err-text)" }}>
            {errorMessage(error)}{" "}
            {(error === "no_fix_workflow" || error === "no_fix_repo") && <Link href="/settings/integrations#github" style={{ color: "inherit" }}>Set it up</Link>}
          </p>
        )}
        <div className="row gap-2" style={{ flexWrap: "wrap" }}>
          {!fix && button("Write a fix", true)}
          {fix?.prUrl && <a className="btn primary sm" href={fix.prUrl} target="_blank" rel="noreferrer">{merged || turnedDown || fix.status !== "ready" ? "See pull request" : "Review pull request"}</a>}
          {fix && !fix.prUrl && fix.issueUrl && <a className="btn sm" href={fix.issueUrl} target="_blank" rel="noreferrer">See on GitHub</a>}
          {fix?.status === "people" && button("Try again", false)}
        </div>
      </div>
    </Card>
  );
}

function Diff({ diff, lines }: { diff: string; lines: number }) {
  return (
    <details>
      <summary className="text-xs" style={{ cursor: "pointer", color: "var(--ink)" }}>See the change ({lines} lines)</summary>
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
