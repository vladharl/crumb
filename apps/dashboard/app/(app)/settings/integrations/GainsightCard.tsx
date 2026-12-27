"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Ic } from "@crumb/ui";
import { useConfirm } from "@/components/confirm";
import { errorMessage } from "@/lib/action-error";
import { connectGainsight, disconnectGainsight, syncGainsightNow, type GainsightInput } from "./success-actions";

// Settings > Connections > Gainsight: tenant URL + access key, the three
// fields Crumb reads, and (optional) the Timeline activity type Crumb writes
// status changes as.

function gsError(code: string): string {
  switch (code) {
    case "gs_bad_url":     return "Paste your Gainsight URL, like https://acme.gainsightcloud.com.";
    case "gs_bad_key":     return "That access key looks incomplete.";
    case "gs_bad_field":   return "Use field API names, like RenewalDate or Health__gc.";
    case "gs_bad_author":  return "Timeline entries need the email of a Gainsight user to post as.";
    case "gs_rejected":    return "Gainsight didn't accept that key. Check it and try again.";
    case "gs_unreachable": return "Couldn't reach Gainsight. Check the URL and field names, then try again.";
    case "plan_required":  return "Gainsight is paused on your current plan.";
    case "demo_read_only": return "The demo is read-only.";
    default:               return errorMessage(code);
  }
}

const errStyle = { color: "var(--err-text)" } as const;
const field = { flex: "1 1 200px", maxWidth: 320 } as const;

export function GainsightConnectForm({ defaults }: { defaults: Pick<GainsightInput, "healthField" | "renewalField" | "riskField"> }) {
  const router = useRouter();
  const [v, setV] = useState<GainsightInput>({ baseUrl: "", key: "", activityType: "", author: "", ...defaults });
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const set = (k: keyof GainsightInput) => (e: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: e.target.value });
  return (
    <form
      className="col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          setError(null);
          const r = await connectGainsight(v).catch(() => ({ ok: false as const, error: "gs_unreachable" }));
          if (r.ok) { setV({ ...v, key: "" }); router.refresh(); } else setError(gsError(r.error));
        });
      }}
    >
      <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
        <input className="input" value={v.baseUrl} onChange={set("baseUrl")} placeholder="https://acme.gainsightcloud.com"
          aria-label="Gainsight URL" spellCheck={false} style={field} />
        <input className="input mono" type="password" autoComplete="off" spellCheck={false} value={v.key}
          onChange={set("key")} placeholder="Access key" aria-label="Gainsight access key" style={field} />
      </div>
      <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
        <label className="col gap-1 text-xs muted" style={field}>Health field
          <input className="input mono" value={v.healthField} onChange={set("healthField")} spellCheck={false} />
        </label>
        <label className="col gap-1 text-xs muted" style={field}>Renewal field
          <input className="input mono" value={v.renewalField} onChange={set("renewalField")} spellCheck={false} />
        </label>
        <label className="col gap-1 text-xs muted" style={field}>Risk field
          <input className="input mono" value={v.riskField} onChange={set("riskField")} spellCheck={false} />
        </label>
      </div>
      <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
        <label className="col gap-1 text-xs muted" style={field}>Timeline activity type (optional)
          <input className="input" value={v.activityType} onChange={set("activityType")} placeholder="Update" />
        </label>
        <label className="col gap-1 text-xs muted" style={field}>Post as (Gainsight user)
          <input className="input" type="email" value={v.author} onChange={set("author")} placeholder="cs-ops@acme.com" disabled={!v.activityType.trim()} />
        </label>
      </div>
      <div className="row gap-2">
        <Btn sm variant="primary" type="submit" disabled={pending || !v.baseUrl.trim() || !v.key.trim()} icon={<Ic.plug style={{ width: 12, height: 12 }} />}>
          {pending ? "Checking…" : "Connect"}
        </Btn>
      </div>
      <p className="text-xs muted note">Create the key in <b>Administration</b> → <b>Connectors 2.0</b> → <b>Gainsight API</b>.</p>
      {error && <span className="text-xs" style={errStyle}>{error}</span>}
    </form>
  );
}

export function GainsightActions() {
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, startTransition] = useTransition();
  const [note, setNote] = useState<string | null>(null);
  return (
    <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
      <Btn sm disabled={pending} onClick={() => startTransition(async () => {
        const r = await syncGainsightNow();
        setNote(r.ok ? `Synced. ${r.matched ?? 0} accounts matched.` : gsError(r.error));
        router.refresh();
      })}>{pending ? "Syncing…" : "Sync now"}</Btn>
      <Btn sm disabled={pending} onClick={async () => {
        const ok = await confirm({
          title: "Disconnect Gainsight?",
          body: "Health, renewal and risk leave your accounts. Timeline entries already posted stay in Gainsight.",
          confirmLabel: "Disconnect",
          destructive: true,
        });
        if (!ok) return;
        startTransition(async () => { const r = await disconnectGainsight(); if (r.ok) router.refresh(); });
      }}>Disconnect</Btn>
      {note && <span className="text-xs muted">{note}</span>}
    </div>
  );
}
