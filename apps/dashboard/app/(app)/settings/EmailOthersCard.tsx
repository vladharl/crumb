"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { Card, CardHead, Dropdown } from "@crumb/ui";
import { setEmailOthers } from "@/app/start/actions";

// Who hears back by email when their request didn't come through the widget or
// the ideas page (workspaces.email_other_sources). Those customers always do.
export function EmailOthersCard({ initial, isAdmin }: { initial: boolean; isAdmin: boolean }) {
  const [on, setOn] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <Card>
      <CardHead title="Customers from other tools" />
      <div className="card-body col gap-3">
        <p className="text-sm muted" style={{ margin: 0 }}>
          When a request came in through a tool like Intercom or Slack, or from a file.
        </p>
        <div>
          <Dropdown
            ariaLabel="Customers from other tools hear back"
            value={on ? "crumb" : "you"}
            disabled={pending || !isAdmin}
            options={[{ value: "you", label: "You tell them yourself" }, { value: "crumb", label: "Crumb emails them" }]}
            onChange={v => {
              const next = v === "crumb";
              if (next === on) return;
              setOn(next); setError(null);
              start(async () => {
                const r = await setEmailOthers(next).catch(() => ({ ok: false as const, error: "That didn't save. Try again." }));
                if (!r.ok) { setOn(!next); setError(r.error); }
              });
            }}
          />
        </div>
        {!isAdmin && <p className="text-xs muted" style={{ margin: 0 }}>Only workspace admins can change this.</p>}
        {error && <span role="alert" className="text-xs" style={{ color: "var(--err-text)" }}>{error}</span>}
      </div>
    </Card>
  );
}
