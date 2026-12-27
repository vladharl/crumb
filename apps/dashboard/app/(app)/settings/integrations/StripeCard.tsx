"use client";

import { useEffect, useState } from "react";
import { attempt, useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Dropdown, Ic } from "@crumb/ui";
import { useConfirm } from "@/components/confirm";
import { useDone } from "@/lib/useDone";
import { errorMessage } from "@/lib/action-error";
import {
  connectStripe, disconnectStripe, getStripeStatus, ignoreStripeCustomer, linkStripeCustomer, syncStripeNow,
} from "./stripe-actions";

// Settings > Connections > Stripe: paste a read-only key, and ARR fills in
// from active subscriptions. Customers Crumb couldn't place show as a short
// list with one dropdown each.

function stripeError(code: string): string {
  switch (code) {
    case "publishable_key": return "That's a publishable key. Paste a secret or restricted key (rk_… or sk_…).";
    case "bad_key":         return "That doesn't look like a Stripe secret key. It starts with rk_ or sk_.";
    case "key_rejected":    return "Stripe didn't accept that key. Check it wasn't rolled or expired.";
    case "key_permission":  return "That key can't read subscriptions. In Stripe, set Customers and Subscriptions to Read.";
    case "unreachable":     return "Couldn't reach Stripe. Try again in a minute.";
    case "plan_required":   return "Stripe sync is paused on your current plan.";
    case "failed":          return "Stripe stopped answering, so nothing updated. It tries again within the hour.";
    case "demo_read_only":  return "The demo is read-only.";
    default:                return errorMessage(code);
  }
}

const errStyle = { color: "var(--err-text)" } as const;

export function StripeConnectForm() {
  const router = useRouter();
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  return (
    <form
      className="col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          setError(null);
          const r = await connectStripe(key);
          if (r.ok) { setKey(""); router.refresh(); }
          else setError(stripeError(r.error));
        });
      }}
    >
      <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
        <input
          className="input mono"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder="rk_live_…"
          aria-label="Stripe restricted key"
          style={{ flex: "1 1 240px", maxWidth: 360 }}
        />
        <Btn sm variant="primary" type="submit" disabled={pending || !key.trim()} icon={<Ic.plug style={{ width: 12, height: 12 }} />}>
          {pending ? "Checking…" : "Connect Stripe"}
        </Btn>
      </div>
      <ol className="text-xs muted" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.6 }}>
        <li><a href="https://dashboard.stripe.com/apikeys/create" target="_blank" rel="noopener noreferrer">Create a key in Stripe</a></li>
        <li>Pick <b>Vendor</b>, then <b>Custom permissions</b></li>
        <li>Set <b>Customers</b> and <b>Subscriptions</b> to <b>Read</b>, then paste the key here</li>
      </ol>
      {error && <span className="text-xs" style={errStyle}>{error}</span>}
    </form>
  );
}

export function StripeSyncButton() {
  const router = useRouter();
  const [running, setRunning] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [started, setStarted] = useState(0);

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async (wasRunning: boolean) => {
      const s = await getStripeStatus().catch(() => null);
      if (!live || !s) return;
      setRunning(s.running);
      setLastError(s.lastError);
      if (s.running) timer = setTimeout(() => void load(true), 2000);
      else if (wasRunning) router.refresh();
    };
    void load(started > 0);
    return () => { live = false; clearTimeout(timer); };
  }, [router, started]);

  const busy = pending || running;
  const synced = useDone(busy, !!error);
  return (
    <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
      <Btn
        sm
        icon={synced ? <Ic.check style={{ width: 11, height: 11 }} /> : <Ic.chevR style={{ width: 11, height: 11 }} />}
        disabled={busy}
        aria-busy={busy || undefined}
        data-done={synced || undefined}
        onClick={() => startTransition(async () => {
          setError(null);
          const r = await syncStripeNow();
          if (r.ok) setStarted((n) => n + 1);
          else setError(stripeError(r.error));
        })}
      >
        {busy ? "Syncing…" : synced ? "Synced" : "Sync now"}
      </Btn>
      {(error || (!busy && lastError)) && <span className="text-xs" style={errStyle}>{error ?? stripeError(lastError!)}</span>}
    </div>
  );
}

export function DisconnectStripeButton() {
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, startTransition] = useTransition();
  return (
    <Btn
      sm
      disabled={pending}
      onClick={async () => {
        const ok = await confirm({
          title: "Disconnect Stripe?",
          body: "Accounts keep their current ARR, but it stops refreshing from Stripe.",
          confirmLabel: "Disconnect",
          destructive: true,
        });
        if (!ok) return;
        startTransition(async () => {
          const r = await disconnectStripe();
          if (r.ok) router.refresh();
        });
      }}
    >
      {pending ? "Disconnecting…" : "Disconnect"}
    </Btn>
  );
}

export type UnmatchedCustomer = { id: string; name: string | null; email: string | null; arr: string };

// One row per Stripe customer Crumb couldn't place. The dropdown links it to
// an account, makes a new one, or hides it.
export function StripeUnmatched({ customers, accounts, canEdit }: {
  customers: UnmatchedCustomer[];
  accounts: Array<{ id: string; name: string }>;
  canEdit: boolean;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [gone, setGone] = useState<Set<string>>(new Set());
  const rows = customers.filter((c) => !gone.has(c.id));
  if (rows.length === 0) return null;

  const options = [
    { value: "new", label: "New account" },
    { value: "ignore", label: "Ignore" },
    ...accounts.map((a) => ({ value: a.id, label: a.name })),
  ];

  function choose(id: string, value: string) {
    setGone((s) => new Set(s).add(id)); // optimistic
    startTransition(async () => {
      setError(null);
      const r = await attempt(value === "ignore" ? ignoreStripeCustomer(id) : linkStripeCustomer(id, value));
      if (r.ok) router.refresh();
      else {
        setGone((s) => { const n = new Set(s); n.delete(id); return n; });
        setError(stripeError(r.error));
      }
    });
  }

  return (
    <div className="col gap-2">
      <span className="eyebrow">Not matched · {rows.length}</span>
      <div className="col" style={{ borderTop: "1px solid var(--border)" }}>
        {rows.map((c) => (
          <div key={c.id} className="row gap-3 center" style={{ padding: "8px 0", borderBottom: "1px solid var(--border)", flexWrap: "wrap" }}>
            <div className="col" style={{ flex: "1 1 200px", minWidth: 0 }}>
              <span className="text-sm" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.name || c.email || "Unnamed customer"}</span>
              {c.name && c.email && <span className="text-xs muted" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.email}</span>}
            </div>
            <span className="text-sm mono">{c.arr}</span>
            {canEdit && (
              <div style={{ width: 200 }}>
                <Dropdown
                  ariaLabel={`Account for ${c.name || c.email || "this customer"}`}
                  value=""
                  placeholder="Link to…"
                  searchable={accounts.length > 8}
                  disabled={pending}
                  onChange={(v) => choose(c.id, v)}
                  buttonStyle={{ width: "100%" }}
                  options={options}
                />
              </div>
            )}
          </div>
        ))}
      </div>
      {error && <span className="text-xs" style={errStyle}>{error}</span>}
    </div>
  );
}
