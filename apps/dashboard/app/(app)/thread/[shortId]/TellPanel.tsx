"use client";

import Link from "next/link";
import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Card, CardHead, Ic } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { sourceLabel } from "@/lib/insights/scope";
import type { TellPerson } from "@/lib/items/mutations";
import { tell } from "./tell-actions";

const WHY: Record<string, string> = {
  no_email: "No email on file",
  unsubscribed: "Turned off status emails",
  muted: "Muted status emails",
  not_configured: "Not emailed, email is off",
};

/**
 * Tell: one place to tell everyone on a shipped or declined request. Crumb
 * emails the people it may email. People who asked in another tool get a link
 * to answer them there, then "Mark told".
 */
export function TellPanel({ shortId, status, people, canWrite }: { shortId: string; status: string; people: TellPerson[]; canWrite: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const waiting = people.filter((p) => !p.told);
  const emailable = waiting.filter((p) => p.how === "email");
  const [picked, setPicked] = useState<Set<string>>(() => new Set(emailable.map((p) => p.submitterId)));
  const word = status === "shipped" ? "shipped" : "won't ship";

  const send = (email: string[], byHand: string[]) => start(async () => {
    const r = await tell({ shortId, email, byHand });
    if (!r.ok) { toast.show({ message: "Couldn't tell them. Try again.", tone: "error" }); return; }
    router.refresh();
    const parts = [r.emailed ? `Emailed ${r.emailed}` : "", r.marked ? `marked ${r.marked} told` : "", r.failed ? `${r.failed} not delivered` : ""].filter(Boolean);
    toast.show({ message: parts.length ? `${parts.join(", ")}.` : "No one new to tell.", tone: r.failed ? "error" : undefined });
  });

  return (
    <Card id="tell">
      <CardHead title={waiting.length ? `Tell them it ${word} · ${waiting.length}` : "Everyone was told"} />
      <div className="card-body col gap-3">
        <ul className="col gap-2" style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {people.map((p) => (
            <li key={p.submitterId} className="row gap-2 center between" style={{ flexWrap: "wrap" }}>
              <label className="row gap-2 center" style={{ minWidth: 0 }}>
                {canWrite && !p.told && p.how === "email" && (
                  <input
                    type="checkbox"
                    checked={picked.has(p.submitterId)}
                    onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(p.submitterId); else n.delete(p.submitterId); return n; })}
                    aria-label={`Email ${p.name}`}
                  />
                )}
                <span className="col" style={{ minWidth: 0 }}>
                  <span className="text-sm">{p.name} <span className="muted">· {p.accountName}</span></span>
                  <span className="text-xs muted">
                    {p.how === "email"
                      ? "By email"
                      : p.reason === "source" && p.source
                        ? `Asked in ${sourceLabel(p.source)}`
                        : WHY[p.reason ?? ""] ?? "No email"}
                    {p.shortId !== shortId && <> · on {p.shortId}</>}
                  </span>
                </span>
              </label>
              {p.told ? (
                <span className="text-xs row gap-1 center" style={{ color: "var(--ok-text, var(--mute))" }}><Ic.check style={{ width: 12, height: 12 }} /> Told</span>
              ) : p.how === "by_hand" && canWrite ? (
                <span className="row gap-2 center">
                  {p.sourceUrl && <a className="text-xs" href={p.sourceUrl} target="_blank" rel="noopener noreferrer">Open in {p.source ? sourceLabel(p.source) : "source"}</a>}
                  <Btn sm variant="ghost" disabled={pending} onClick={() => send([], [p.submitterId])}>Mark told</Btn>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
        {canWrite && (
          <div className="row gap-3 center" style={{ flexWrap: "wrap" }}>
            {emailable.length > 0 && (
              <Btn sm variant="primary" disabled={pending || picked.size === 0} onClick={() => send([...picked], [])}>
                {pending ? "Sending…" : `Email ${picked.size}`}
              </Btn>
            )}
            {status === "shipped" && <Link className="text-xs" href="/changelog">Add to the changelog</Link>}
            <Link className="text-xs" href="/notices">Message more customers</Link>
          </div>
        )}
      </div>
    </Card>
  );
}
