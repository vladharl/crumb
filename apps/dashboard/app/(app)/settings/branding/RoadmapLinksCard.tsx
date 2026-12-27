"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Card, CardHead, Dropdown, Switch } from "@crumb/ui";
import { CopySnippetButton } from "../install/CopySnippetButton";
import { createRoadmapLink, revokeRoadmapLink } from "./roadmap-links-actions";

export type LinkRow = {
  id: string; name: string; url: string; accountName: string | null;
  includeUnpublished: boolean; lastViewed: string | null;
};

// Private roadmap links: one per audience (a customer, a partner, the board).
// Works whether or not the public pages are on. Each link can tie to an
// account, so its initiatives that account asked for are marked.
export function RoadmapLinksCard({ links, accounts, isAdmin }: {
  links: LinkRow[];
  accounts: Array<{ id: string; name: string }>;
  isAdmin: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [accountId, setAccountId] = useState("");
  const [unpublished, setUnpublished] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  const add = () => start(async () => {
    setError(null);
    const r = await createRoadmapLink({ name, accountId: accountId || null, includeUnpublished: unpublished });
    if (!r.ok) { setError(r.error); return; }
    setAdding(false); setName(""); setAccountId(""); setUnpublished(false);
    router.refresh();
  });
  const revoke = (id: string) => start(async () => {
    setError(null);
    const r = await revokeRoadmapLink(id);
    if (!r.ok) setError(r.error);
    router.refresh();
  });

  return (
    <Card>
      <CardHead title="Private roadmap links" after={isAdmin && !adding ? <Btn sm onClick={() => setAdding(true)}>New link</Btn> : undefined} />
      <div className="card-body col gap-4">
        <p className="text-sm note">A roadmap for one customer, partner or your board. Only people with the link can open it.</p>
        {adding && (
          <div className="col gap-3" style={{ padding: 12, border: "1px solid var(--line)", borderRadius: "var(--r-md)" }}>
            <div className="col gap-1">
              <label className="eyebrow" htmlFor="rl-name">For</label>
              <input id="rl-name" className="input" value={name} maxLength={80} placeholder="Acme leadership" onChange={e => setName(e.target.value)} />
            </div>
            <div className="col gap-1">
              <span className="eyebrow">Customer</span>
              <Dropdown ariaLabel="Customer" value={accountId} searchable
                options={[{ value: "", label: "No customer" }, ...accounts.map(a => ({ value: a.id, label: a.name }))]}
                onChange={setAccountId} />
              <span className="text-2xs muted">Marks what this customer asked for.</span>
            </div>
            <label className="row gap-3 center" style={{ cursor: "pointer" }}>
              <Switch on={unpublished} onClick={() => setUnpublished(v => !v)} />
              <span className="text-sm">Include roadmap items that aren't public</span>
            </label>
            <div className="row gap-2">
              <Btn variant="primary" onClick={add} disabled={pending || !name.trim()}>Create link</Btn>
              <Btn onClick={() => { setAdding(false); setError(null); }}>Cancel</Btn>
            </div>
          </div>
        )}
        {isAdmin && links.length === 0 && !adding && <p className="text-sm muted">No links yet.</p>}
        {links.map(l => (
          <div key={l.id} className="col gap-1" style={{ paddingTop: 8, borderTop: "1px solid var(--line)" }}>
            <div className="row gap-3 center" style={{ flexWrap: "wrap" }}>
              <span className="text-sm fw-med grow" style={{ minWidth: 0 }}>{l.name}</span>
              <CopySnippetButton snippet={l.url} label={`Copy the link for ${l.name}`} />
              {isAdmin && <Btn sm onClick={() => revoke(l.id)} disabled={pending}>Revoke</Btn>}
            </div>
            <span className="text-xs muted">
              {[l.accountName, l.includeUnpublished ? "Includes non-public" : "Public roadmap items only", l.lastViewed ? `Opened ${l.lastViewed}` : "Not opened yet"].filter(Boolean).join(" · ")}
            </span>
          </div>
        ))}
        {!isAdmin && <p className="text-xs muted note">Only workspace admins can see and share these links.</p>}
        {error && <div role="alert" className="text-sm" style={{ background: "var(--err-bg)", border: "1px solid var(--err-border)", color: "var(--err-text)", borderRadius: "var(--r-sm)", padding: "8px 10px" }}>{error}</div>}
      </div>
    </Card>
  );
}
