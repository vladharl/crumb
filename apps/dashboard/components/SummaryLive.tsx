"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Btn, Card, CardHead, SkeletonLine } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { checkSummary, runSummary } from "@/app/(app)/summary-actions";

const CHECK_MS = 2_000;

/** The AI summary card: brings its summary up to date by itself, and on demand. */
export function SummaryLive({ kind, id, due, canRun, bare, error: firstError, children }: {
  kind: string; id: string;
  /** Out of date, or being written now: start it (or follow it) on arrival. */
  due: boolean;
  canRun: boolean;
  bare?: boolean;
  error: string | null;
  /** The saved summary, if there is one. */
  children: ReactNode;
}) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(due);
  const [error, setError] = useState(firstError);
  const here = useRef(true);
  const following = useRef(false);

  const run = useCallback(async (auto: boolean) => {
    if (following.current) return;
    following.current = true;
    setBusy(true);
    setError(null);
    let failed: string | null = null;
    try {
      let s = await runSummary(kind, id, auto);
      while (s.running && here.current) {
        await new Promise(r => setTimeout(r, CHECK_MS));
        if (here.current && !document.hidden) s = await checkSummary(kind, id);
      }
      failed = s.error;
    } catch {
      failed = "Couldn't summarize. Try again.";
    }
    following.current = false;
    if (!here.current) return;
    setBusy(false);
    setError(failed);
    if (!failed) router.refresh();
    else if (!auto) toast.show({ message: failed, tone: "error" });
  }, [kind, id, router, toast]);

  useEffect(() => {
    here.current = true;
    return () => { here.current = false; };
  }, []);
  useEffect(() => { if (due) void run(true); }, [due, run]);

  // An account is one customer; an initiative or area hears from many.
  const title = kind === "account" ? "What they asked" : "What customers asked";
  const button = canRun ? (
    <Btn sm disabled={busy} onClick={() => void run(false)}>{busy ? "Refreshing…" : "Refresh"}</Btn>
  ) : null;
  const body = children ?? (error
    ? <p className="text-sm muted" style={{ margin: 0 }}>{error}</p>
    : (
      <div className="col gap-3" role="status" aria-label="Summarizing">
        <SkeletonLine />
        <SkeletonLine width="85%" />
        <SkeletonLine width="60%" />
      </div>
    ));

  if (bare) {
    return (
      <section className="col gap-2">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <h3 className="eyebrow">{title}</h3>{button}
        </div>
        {body}
      </section>
    );
  }
  return (
    <Card>
      <CardHead title={title} after={button} />
      <div className="card-body">{body}</div>
    </Card>
  );
}
