"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import Link from "next/link";
import { Btn, Dropdown, Pill } from "@crumb/ui";
import { useToast } from "@/components/toast";
import type { Preview } from "@/lib/flow/run";
import { stopText } from "@/lib/flow/words";
import { tryRules } from "./actions";

const NOBODY = "Inbox";

// "Try on past requests": the saved rules on what already came in.
export function TryRules() {
  const toast = useToast();
  const [busy, start] = useTransition();
  const [p, setP] = useState<Preview | null>(null);
  const [show, setShow] = useState("all");
  const go = () => start(async () => {
    const r = await tryRules().catch(() => ({ ok: false as const, error: "That didn't work. Try again." }));
    if (r.ok) { setP(r.preview); setShow("all"); } else toast.show({ message: r.error, tone: "error" });
  });
  if (!p) return <div><Btn sm onClick={go} disabled={busy}>{busy ? "Trying…" : "Try on past requests"}</Btn></div>;
  // By number: a team can have any name.
  const only = p.places[Number(show)];
  const rows = show === "all" || !only ? p.rows : p.rows.filter((r) => r.place === only.place);
  return (
    <div className="wf-form col gap-2" aria-live="polite">
      <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
        <Dropdown ariaLabel="Show" value={show} onChange={setShow}
          options={[{ value: "all", label: `All ${p.total}` }, ...p.places.map((l, i) => ({ value: String(i), label: `${l.place ?? NOBODY}: ${l.n}` }))]} />
        <span className="row gap-1" style={{ marginLeft: "auto" }}>
          <Btn sm variant="ghost" onClick={go} disabled={busy}>Try again</Btn>
          <Btn sm variant="ghost" onClick={() => setP(null)}>Close</Btn>
        </span>
      </div>
      <div className="col" style={{ maxHeight: 340, overflowY: "auto" }}>
        {rows.map((r) => (
          <div key={r.shortId} className="row gap-3 center wf-row" style={{ flexWrap: "nowrap" }}>
            <div className="col grow" style={{ minWidth: 0, flexBasis: 0 }}>
              <Link href={`/thread/${r.shortId}`} className="text-sm truncate" style={{ color: "inherit" }}>{r.title}</Link>
              <span className="text-xs muted">{r.stopped ? stopText(r.stopped) : r.rule ?? "No rule matched"}</span>
            </div>
            <div className="col" style={{ alignItems: "flex-end", gap: 2, flex: "none", maxWidth: "45%" }}>
              <Pill>{r.place ?? NOBODY}</Pill>
              {(r.who || !r.place) && <span className="text-xs muted truncate" style={{ maxWidth: "100%" }}>{r.who ?? "nobody yet"}</span>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
