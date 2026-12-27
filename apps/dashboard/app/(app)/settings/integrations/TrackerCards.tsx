"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Ic } from "@crumb/ui";
import { useConfirm } from "@/components/confirm";
import { errorMessage } from "@/lib/action-error";
import { connectAzureDevops, connectServicenow, disconnectTracker } from "./tracker-actions";

// Settings > Connections > Azure DevOps and ServiceNow: paste a token (or a
// user and password), Crumb checks it with one call, then tickets can be
// created and linked from any request.

function trackerError(code: string, name: string): string {
  switch (code) {
    case "tracker_bad_org":      return "Paste your organization URL, like https://dev.azure.com/acme.";
    case "tracker_bad_instance": return "Paste your instance URL, like https://acme.service-now.com.";
    case "tracker_bad_token":    return "That token looks incomplete.";
    case "tracker_rejected":     return `${name} didn't accept that. Check it and try again.`;
    case "tracker_no_projects":  return "That token can't see any projects.";
    case "tracker_unreachable":  return `Couldn't reach ${name}. Check the URL, then try again.`;
    case "plan_required":        return `${name} is paused on your current plan.`;
    case "demo_read_only":       return "The demo is read-only.";
    default:                     return errorMessage(code);
  }
}

const errStyle = { color: "var(--err-text)" } as const;
const field = { flex: "1 1 200px", maxWidth: 320 } as const;

function useConnect(name: string) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const run = (f: () => Promise<{ ok: true } | { ok: false; error: string }>, done: () => void) =>
    startTransition(async () => {
      setError(null);
      const r = await f().catch(() => ({ ok: false as const, error: "tracker_unreachable" }));
      if (r.ok) { done(); router.refresh(); }
      else setError(trackerError(r.error, name));
    });
  return { error, pending, run };
}

export function AzureDevopsConnectForm() {
  const [org, setOrg] = useState("");
  const [pat, setPat] = useState("");
  const { error, pending, run } = useConnect("Azure DevOps");
  return (
    <form
      className="col gap-2"
      onSubmit={(e) => { e.preventDefault(); run(() => connectAzureDevops({ org, pat }), () => setPat("")); }}
    >
      <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
        <input className="input" value={org} onChange={(e) => setOrg(e.target.value)} placeholder="https://dev.azure.com/acme"
          aria-label="Azure DevOps organization URL" spellCheck={false} style={field} />
        <input className="input mono" type="password" autoComplete="off" spellCheck={false} value={pat}
          onChange={(e) => setPat(e.target.value)} placeholder="Personal access token" aria-label="Azure DevOps personal access token" style={field} />
        <Btn sm variant="primary" type="submit" disabled={pending || !org.trim() || !pat.trim()} icon={<Ic.plug style={{ width: 12, height: 12 }} />}>
          {pending ? "Checking…" : "Connect"}
        </Btn>
      </div>
      <ol className="text-xs muted" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.6 }}>
        <li>In Azure DevOps, open <b>User settings</b> → <b>Personal access tokens</b> → <b>New token</b></li>
        <li>Set <b>Work Items</b> to <b>Read, write &amp; manage</b> and <b>Project and Team</b> to <b>Read</b></li>
      </ol>
      {error && <span className="text-xs" style={errStyle}>{error}</span>}
    </form>
  );
}

export function ServicenowConnectForm() {
  const [instance, setInstance] = useState("");
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const { error, pending, run } = useConnect("ServiceNow");
  return (
    <form
      className="col gap-2"
      onSubmit={(e) => { e.preventDefault(); run(() => connectServicenow({ instance, user, password }), () => setPassword("")); }}
    >
      <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
        <input className="input" value={instance} onChange={(e) => setInstance(e.target.value)} placeholder="https://acme.service-now.com"
          aria-label="ServiceNow instance URL" spellCheck={false} style={field} />
        <input className="input" value={user} onChange={(e) => setUser(e.target.value)} placeholder="Integration user"
          aria-label="ServiceNow user" autoComplete="off" spellCheck={false} style={field} />
        <input className="input" type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)}
          placeholder="Password" aria-label="ServiceNow password" style={field} />
        <Btn sm variant="primary" type="submit" disabled={pending || !instance.trim() || !user.trim() || !password} icon={<Ic.plug style={{ width: 12, height: 12 }} />}>
          {pending ? "Checking…" : "Connect"}
        </Btn>
      </div>
      <p className="text-xs muted note">Use a user with the <b>itil</b> role (or read and write on the table tickets go to).</p>
      {error && <span className="text-xs" style={errStyle}>{error}</span>}
    </form>
  );
}

export function DisconnectTrackerButton({ kind }: { kind: "azure_devops" | "servicenow" }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, startTransition] = useTransition();
  const name = kind === "azure_devops" ? "Azure DevOps" : "ServiceNow";
  return (
    <Btn
      sm
      disabled={pending}
      onClick={async () => {
        const ok = await confirm({
          title: `Disconnect ${name}?`,
          body: "Linked tickets stay on their requests but stop updating.",
          confirmLabel: "Disconnect",
          destructive: true,
        });
        if (!ok) return;
        startTransition(async () => {
          const r = await disconnectTracker(kind);
          if (r.ok) router.refresh();
        });
      }}
    >
      {pending ? "Disconnecting…" : "Disconnect"}
    </Btn>
  );
}
