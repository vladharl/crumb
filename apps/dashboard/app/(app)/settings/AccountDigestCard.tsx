"use client";

import { useState, useTransition } from "react";
import { Card, CardHead, Dropdown, Pill } from "@crumb/ui";
import { setAccountDigest } from "./branding/actions";

// Workspace switch for account digests (lib/account-digest). Off by default.
export function AccountDigestCard({ initial, initialNewsOnly, isAdmin }: { initial: string | null; initialNewsOnly: boolean; isAdmin: boolean }) {
  const [cadence, setCadence] = useState<string>(initial ?? "off");
  const [newsOnly, setNewsOnly] = useState(initialNewsOnly);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function save(nextCadence: string, nextNews: boolean) {
    const prev = { cadence, newsOnly };
    setCadence(nextCadence); setNewsOnly(nextNews); setError(null);
    start(async () => {
      const r = await setAccountDigest(nextCadence === "off" ? null : nextCadence, nextNews);
      if (!r.ok) { setError(r.error); setCadence(prev.cadence); setNewsOnly(prev.newsOnly); }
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
                onChange={v => { if (v) save(v, newsOnly); }}
                options={[{ value: "off", label: "Off" }, { value: "weekly", label: "Weekly" }, { value: "monthly", label: "Monthly" }]}
              />
            </div>
            <label className="row gap-2 center text-sm" style={{ cursor: "pointer" }}>
              <input type="checkbox" checked={newsOnly} disabled={pending} onChange={e => save(cadence, e.target.checked)} />
              Only when there&apos;s news: skip an account none of whose requests changed status during the period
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
