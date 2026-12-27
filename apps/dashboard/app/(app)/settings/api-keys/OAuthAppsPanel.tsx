"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Pill } from "@crumb/ui";
import { useConfirm } from "@/components/confirm";
import { CopySnippetButton } from "@/app/(app)/settings/install/CopySnippetButton";
import { scopeLabel } from "@/lib/api-scopes";
import { disconnectApp, registerApp, removeApp } from "./oauth-actions";

export type AppView = { id: string; name: string; clientId: string; redirectUris: string[]; shared: boolean };
export type GrantView = { clientId: string; app: string; userId: string; user: string; scopes: string[] };

/** Registered OAuth apps (admins) and the apps people have connected. */
export function OAuthAppsPanel({ apps, grants, isAdmin, meId }: { apps: AppView[]; grants: GrantView[]; isAdmin: boolean; meId: string }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [name, setName] = useState("");
  const [uris, setUris] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<{ name: string; clientId: string; secret: string } | null>(null);
  const [pending, start] = useTransition();

  const add = () => start(async () => {
    setError(null);
    const r = await registerApp(name, uris);
    if (r.ok) { setMade(r); setName(""); setUris(""); router.refresh(); } else setError(r.error);
  });

  return (
    <div className="col gap-4">
      {made && (
        <div className="col gap-2" style={{ background: "var(--bone-2)", border: "var(--border)", borderRadius: "var(--r-sm)", padding: "12px 14px" }}>
          <span className="text-sm fw-med">“{made.name}” registered. Copy the secret now</span>
          <span className="text-xs muted">You won&apos;t see the secret again.</span>
          <div className="mono text-xs" style={{ wordBreak: "break-all" }}>client_id: {made.clientId}</div>
          <div className="mono text-xs" style={{ wordBreak: "break-all", background: "var(--surface)", border: "var(--border)", borderRadius: "var(--r-sm)", padding: "8px 10px" }}>{made.secret}</div>
          <div className="row gap-2">
            <CopySnippetButton snippet={made.secret} label="Copy secret" />
            <Btn sm onClick={() => setMade(null)}>Done</Btn>
          </div>
        </div>
      )}

      {isAdmin && (
        <div className="col gap-2">
          <div className="row gap-2" style={{ flexWrap: "wrap" }}>
            <input className="input" aria-label="App name" placeholder="App name" value={name} onChange={e => setName(e.target.value)} style={{ flex: 1, minWidth: 200 }} />
            <input className="input" aria-label="Redirect URLs" placeholder="https://app.example.com/callback" value={uris} onChange={e => setUris(e.target.value)} style={{ flex: 2, minWidth: 260 }} />
            <Btn variant="primary" onClick={add} disabled={pending || !name.trim() || !uris.trim()}>Register app</Btn>
          </div>
          {error && <span className="text-xs" style={{ color: "var(--err-text)" }}>{error}</span>}
        </div>
      )}

      {apps.length === 0 ? <p className="text-sm muted" style={{ margin: 0 }}>No apps yet.</p> : (
        <div className="col gap-2">
          {apps.map(a => {
            const mine = grants.filter(g => g.clientId === a.id);
            return (
              <div key={a.id} className="col gap-2" style={{ border: "var(--border)", borderRadius: "var(--r-sm)", padding: "10px 12px" }}>
                <div className="row between center" style={{ gap: 12, flexWrap: "wrap" }}>
                  <div className="col gap-1" style={{ minWidth: 0 }}>
                    <span className="text-sm fw-med">{a.name}</span>
                    {!a.shared && <span className="text-xs muted mono" style={{ wordBreak: "break-all" }}>{a.clientId} · {a.redirectUris.join(", ")}</span>}
                  </div>
                  <div className="row gap-2 center">
                    <Pill ring>{mine.length} connected</Pill>
                    {isAdmin && !a.shared && <Btn sm variant="ghost" disabled={pending} onClick={async () => {
                      if (!(await confirm({ title: `Delete “${a.name}”?`, body: "Everyone who connected it loses access right away. This can't be undone.", confirmLabel: "Delete", destructive: true }))) return;
                      start(async () => { await removeApp(a.id); router.refresh(); });
                    }}>Delete</Btn>}
                  </div>
                </div>
                {mine.map(g => (
                  <div key={g.userId} className="row between center text-xs" style={{ gap: 8, paddingLeft: 12 }}>
                    <span className="muted">{g.user} · {scopeLabel(g.scopes)}</span>
                    {(isAdmin || g.userId === meId) && <Btn sm variant="ghost" disabled={pending} onClick={() => start(async () => { await disconnectApp(a.id, g.userId); router.refresh(); })}>Disconnect</Btn>}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
