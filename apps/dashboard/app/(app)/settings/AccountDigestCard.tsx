"use client";

import { useState, useTransition } from "react";
import { Card, CardHead, Dropdown, Pill } from "@crumb/ui";
import { setAccountDigest } from "./branding/actions";

// Workspace switch for account digests (lib/account-digest). Off by default.
export function AccountDigestCard({ initial, initialQuietOnly, isAdmin }: { initial: string | null; initialQuietOnly: boolean; isAdmin: boolean }) {
  const [cadence, setCadence] = useState<string>(initial ?? "off");
  const [quietOnly, setQuietOnly] = useState(initialQuietOnly);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function save(nextCadence: string, nextQuiet: boolean) {
    const prev = { cadence, quietOnly };
    setCadence(nextCadence); setQuietOnly(nextQuiet); setError(null);
    start(async () => {
      const r = await setAccountDigest(nextCadence === "off" ? null : nextCadence, nextQuiet);
      if (!r.ok) { setError(r.error); setCadence(prev.cadence); setQuietOnly(prev.quietOnly); }
    });
  }

  return (
    <Card>
      <CardHead title="Account digests" after={<Pill>{cadence === "off" ? "Off" : cadence === "weekly" ? "Weekly" : "Monthly"}</Pill>} />
      <div className="card-body col gap-3">
        <p className="text-sm muted" style={{ margin: 0, maxWidth: "62ch" }}>
          Email each customer account a recap of its requests: what shipped, what&apos;s in progress and what&apos;s planned. It goes to the people who sent feedback through the widget, lists only their widget requests, and skips accounts with nothing to report. Each email has an unsubscribe link.
        </p>
        {isAdmin ? (
          <>
            <div className="row gap-3 center" style={{ flexWrap: "wrap" }}>
              <span className="text-sm">Send</span>
              <Dropdown
                size="sm"
                ariaLabel="Account digest frequency"
                value={cadence}
                disabled={pending}
                onChange={v => { if (v) save(v, quietOnly); }}
                options={[{ value: "off", label: "Off" }, { value: "weekly", label: "Weekly" }, { value: "monthly", label: "Monthly" }]}
              />
            </div>
            <label className="row gap-2 center text-sm" style={{ cursor: "pointer" }}>
              <input type="checkbox" checked={quietOnly} disabled={pending} onChange={e => save(cadence, e.target.checked)} />
              Only when quiet: skip an account that got a reply or status email during the period
            </label>
          </>
        ) : (
          <p className="text-xs muted" style={{ margin: 0 }}>Only workspace admins can change this.</p>
        )}
        {error && <span className="text-xs" style={{ color: "var(--err-text)" }}>{error}</span>}
      </div>
    </Card>
  );
}
