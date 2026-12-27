"use client";

import { useState } from "react";
import { attempt, useTransition } from "@/lib/use-save";
import { Btn, Card, CardHead, Dropdown, Pill, Switch } from "@crumb/ui";
import { useConfirm } from "@/components/confirm";
import { CopySnippetButton } from "@/app/(app)/settings/install/CopySnippetButton";
import {
  addDomain, createScimToken, removeConnection, removeDomain, revokeScimToken, saveConnection, setEnforced, setGroupRole, verifyDomain,
} from "./actions";
import { LocalDate } from "@/components/LocalDate";

// Licensed under the Business Source License 1.1 (see ee/LICENSE).

const ADMIN_NOTE = <p className="text-xs muted" style={{ margin: 0 }}>Only workspace admins can change this.</p>;
const Err = ({ e }: { e: string | null }) => (e ? <span className="text-xs" style={{ color: "var(--err-text)" }}>{e}</span> : null);
const box = { border: "var(--border)", borderRadius: "var(--r-sm)", padding: "10px 12px" } as const;

function Label({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="col gap-1">
      <span className="eyebrow">{label}</span>
      {children}
    </label>
  );
}

function CopyRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="row gap-2 center" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
      <div className="col gap-1" style={{ minWidth: 0, flex: 1 }}>
        <span className="text-xs muted">{label}</span>
        <span className="mono text-xs" style={{ wordBreak: "break-all" }}>{value}</span>
      </div>
      <CopySnippetButton snippet={value} label="Copy" />
    </div>
  );
}

// ─── connection ──────────────────────────────────────────────
type Conn = {
  protocol: "saml" | "oidc";
  samlEntityId: string; samlSsoUrl: string; hasCert: boolean;
  oidcIssuer: string; oidcClientId: string; hasSecret: boolean;
  jitRole: string; enforced: boolean;
};
type Urls = { entityId: string; acs: string; metadata: string; oidcRedirect: string; login: string };

const PROTOCOLS = [{ value: "saml", label: "SAML 2.0" }, { value: "oidc", label: "OpenID Connect" }];
const ROLES = [{ value: "viewer", label: "Viewer" }, { value: "support", label: "Support" }, { value: "pm", label: "PM" }];

export function ConnectionCard({ initial, urls, isAdmin, hasVerified }: { initial: Conn | null; urls: Urls; isAdmin: boolean; hasVerified: boolean }) {
  const [f, setF] = useState({
    protocol: initial?.protocol ?? "saml",
    samlEntityId: initial?.samlEntityId ?? "", samlSsoUrl: initial?.samlSsoUrl ?? "", samlCert: "",
    oidcIssuer: initial?.oidcIssuer ?? "", oidcClientId: initial?.oidcClientId ?? "", oidcClientSecret: "",
    jitRole: initial?.jitRole ?? "viewer",
  });
  const [enforced, setEnf] = useState(initial?.enforced ?? false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();
  const confirm = useConfirm();
  const set = (k: keyof typeof f) => (v: string) => { setF({ ...f, [k]: v }); setSaved(false); };
  const input = (k: keyof typeof f, placeholder: string, type = "text") => (
    <input className="input" type={type} value={f[k]} placeholder={placeholder} disabled={!isAdmin || pending}
      onChange={e => set(k)(e.target.value)} autoComplete="off" spellCheck={false} />
  );

  function save() {
    setError(null);
    start(async () => {
      const r = await saveConnection({ ...f, protocol: f.protocol as "saml" | "oidc" });
      if (r.ok) { setSaved(true); setF(x => ({ ...x, samlCert: "", oidcClientSecret: "" })); }
      else setError(r.error);
    });
  }
  function enforce() {
    const next = !enforced;
    setEnf(next); setError(null);
    start(async () => {
      const r = await attempt(setEnforced(next));
      if (!r.ok) { setError(r.error); setEnf(!next); }
    });
  }
  async function remove() {
    const ok = await confirm({ title: "Remove the SSO connection?", body: "Your team signs in with email links again.", confirmLabel: "Remove", destructive: true });
    if (!ok) return;
    start(async () => { const r = await removeConnection(); if (!r.ok) setError(r.error); });
  }

  const status = !initial ? "Not set up" : enforced ? "Required" : "On";
  return (
    <Card>
      <CardHead title="Single sign-on" after={<Pill>{status}</Pill>} />
      <div className="card-body col gap-4">
        <div className="col gap-2" style={box}>
          <span className="text-sm fw-med">Give your identity provider these</span>
          {f.protocol === "saml" ? (
            <>
              <CopyRow label="ACS URL" value={urls.acs} />
              <CopyRow label="Entity ID (audience)" value={urls.entityId} />
              <CopyRow label="Metadata" value={urls.metadata} />
            </>
          ) : (
            <CopyRow label="Redirect URI" value={urls.oidcRedirect} />
          )}
        </div>

        {isAdmin ? (
          <>
            <div className="row gap-3 center" style={{ flexWrap: "wrap" }}>
              <Dropdown size="sm" ariaLabel="Protocol" value={f.protocol} options={PROTOCOLS} onChange={set("protocol")} disabled={pending} />
              <span className="text-sm muted">New people join as</span>
              <Dropdown size="sm" ariaLabel="New people join as" value={f.jitRole} options={ROLES} onChange={set("jitRole")} disabled={pending} />
            </div>
            {f.protocol === "saml" ? (
              <div className="col gap-3">
                <Label label="IdP entity ID">{input("samlEntityId", "http://www.okta.com/exk…")}</Label>
                <Label label="SSO URL">{input("samlSsoUrl", "https://acme.okta.com/app/…/sso/saml")}</Label>
                <Label label={initial?.hasCert ? "Signing certificate (saved, paste to replace)" : "Signing certificate"}>
                  <textarea className="input mono text-xs" rows={4} value={f.samlCert} disabled={pending}
                    placeholder="-----BEGIN CERTIFICATE-----" onChange={e => set("samlCert")(e.target.value)} spellCheck={false} />
                </Label>
              </div>
            ) : (
              <div className="col gap-3">
                <Label label="Issuer">{input("oidcIssuer", "https://login.microsoftonline.com/<tenant>/v2.0")}</Label>
                <Label label="Client ID">{input("oidcClientId", "")}</Label>
                <Label label={initial?.hasSecret ? "Client secret (saved, type to replace)" : "Client secret"}>{input("oidcClientSecret", "", "password")}</Label>
              </div>
            )}
            <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
              <Btn sm variant="primary" disabled={pending} onClick={save}>{pending ? "Saving…" : "Save"}</Btn>
              {initial && <a className="btn sm" href={urls.login}>Test sign-in</a>}
              {initial && <Btn sm variant="ghost" disabled={pending} onClick={remove}>Remove</Btn>}
              {saved && <span className="text-xs muted">Saved</span>}
              <Err e={error} />
            </div>
            {initial && (
              <div className="row gap-3 center" style={{ justifyContent: "space-between", flexWrap: "wrap", ...box }}>
                <div className="col gap-1">
                  <span className="text-sm">Require SSO</span>
                  <span className="text-xs muted">{hasVerified ? "Admins can still use an email link." : "Verify a domain first."}</span>
                </div>
                <Switch on={enforced} disabled={pending || (!hasVerified && !enforced)} label="Require SSO" onClick={enforce} />
              </div>
            )}
          </>
        ) : ADMIN_NOTE}
      </div>
    </Card>
  );
}

// ─── domains ─────────────────────────────────────────────────
type Domain = { id: string; domain: string; token: string; verified: boolean };

export function DomainsCard({ domains, isAdmin }: { domains: Domain[]; isAdmin: boolean }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, after?: () => void) => {
    setError(null);
    start(async () => { const r = await fn(); if (!r.ok) setError(r.error ?? "Something went wrong."); else after?.(); });
  };

  return (
    <Card>
      <CardHead title="Domains" after={<Pill>{domains.filter(d => d.verified).length} verified</Pill>} />
      <div className="card-body col gap-3">
        {domains.map(d => (
          <div key={d.id} className="col gap-2" style={box}>
            <div className="row gap-2 center" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
              <span className="text-sm fw-med">{d.domain}</span>
              <div className="row gap-2 center">
                <Pill ring>{d.verified ? "Verified" : "Not verified"}</Pill>
                {isAdmin && !d.verified && <Btn sm disabled={pending} onClick={() => run(() => verifyDomain(d.id))}>Verify</Btn>}
                {isAdmin && <Btn sm variant="ghost" disabled={pending} onClick={() => run(() => removeDomain(d.id))}>Remove</Btn>}
              </div>
            </div>
            {!d.verified && <CopyRow label={`Add a TXT record on ${d.domain}`} value={`crumb-verify=${d.token}`} />}
          </div>
        ))}
        {isAdmin ? (
          <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
            <input className="input" value={value} onChange={e => setValue(e.target.value)} placeholder="acme.com"
              aria-label="Email domain" style={{ flex: 1, minWidth: 200 }} disabled={pending} />
            <Btn sm variant="primary" disabled={pending || !value.trim()} onClick={() => run(() => addDomain(value), () => setValue(""))}>Add domain</Btn>
          </div>
        ) : ADMIN_NOTE}
        <Err e={error} />
      </div>
    </Card>
  );
}

// ─── SCIM ────────────────────────────────────────────────────
type Token = { id: string; prefix: string; lastUsedAt: string | null; createdAt: string };
type Group = { id: string; name: string; members: number; roleKey: string };
const BASE_ROLES = [{ value: "", label: "Keep roles" }, { value: "admin", label: "Admin" }, { value: "pm", label: "PM" }, { value: "support", label: "Support" }, { value: "viewer", label: "Viewer" }];

function GroupRow({ g, roles, isAdmin }: { g: Group; roles: { value: string; label: string }[]; isAdmin: boolean }) {
  const [key, setKey] = useState(g.roleKey);
  const [note, setNote] = useState<string | null>(null);
  const [pending, start] = useTransition();
  function pick(next: string) {
    const prev = key;
    setKey(next); setNote(null);
    start(async () => {
      const r = await attempt(setGroupRole(g.id, next));
      if (!r.ok) { setKey(prev); setNote(r.error); }
      else if (r.value) setNote(`${r.value} updated`);
    });
  }
  return (
    <div className="row gap-2 center" style={{ justifyContent: "space-between", flexWrap: "wrap", ...box }}>
      <div className="col gap-1">
        <span className="text-sm fw-med">{g.name}</span>
        <span className="text-xs muted">{g.members} {g.members === 1 ? "member" : "members"}{note ? ` · ${note}` : ""}</span>
      </div>
      <Dropdown size="sm" ariaLabel={`Role for ${g.name}`} value={key} options={[...BASE_ROLES, ...roles]} onChange={pick} disabled={!isAdmin || pending} />
    </div>
  );
}

export function ScimCard({ base, tokens, isAdmin, groups, roles }: { base: string; tokens: Token[]; isAdmin: boolean; groups: Group[]; roles: { value: string; label: string }[] }) {
  const [created, setCreated] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const confirm = useConfirm();

  function create() {
    setError(null);
    start(async () => {
      const r = await createScimToken();
      if (r.ok && r.value) setCreated(r.value); else if (!r.ok) setError(r.error);
    });
  }
  async function revoke(t: Token) {
    const ok = await confirm({ title: "Revoke this token?", body: "Your identity provider stops syncing until it has a new one.", confirmLabel: "Revoke", destructive: true });
    if (!ok) return;
    start(async () => { const r = await revokeScimToken(t.id); if (!r.ok) setError(r.error); });
  }

  return (
    <Card>
      <CardHead title="SCIM provisioning" after={<Pill>{tokens.length ? "On" : "Off"}</Pill>} />
      <div className="card-body col gap-3">
        <div className="col gap-2" style={box}>
          <CopyRow label="SCIM base URL" value={base} />
        </div>
        {created && (
          <div className="col gap-2" style={{ background: "var(--bone-2)", ...box }}>
            <span className="text-sm fw-med">Copy the token now. You won&apos;t see it again.</span>
            <div className="mono text-xs" style={{ wordBreak: "break-all" }}>{created}</div>
            <div className="row gap-2">
              <CopySnippetButton snippet={created} label="Copy token" />
              <Btn sm onClick={() => setCreated(null)}>Done</Btn>
            </div>
          </div>
        )}
        {tokens.map(t => (
          <div key={t.id} className="row gap-2 center" style={{ justifyContent: "space-between", flexWrap: "wrap", ...box }}>
            <div className="col gap-1">
              <span className="mono text-xs">{t.prefix}…</span>
              <span className="text-xs muted">Created <LocalDate at={t.createdAt} /></span>
            </div>
            <div className="row gap-2 center">
              <Pill ring>{t.lastUsedAt ? <>Used <LocalDate at={t.lastUsedAt} /></> : "Never used"}</Pill>
              {isAdmin && <Btn sm variant="ghost" disabled={pending} onClick={() => revoke(t)}>Revoke</Btn>}
            </div>
          </div>
        ))}
        {groups.length > 0 && (
          <div className="col gap-2">
            <span className="eyebrow">Groups</span>
            {groups.map(g => <GroupRow key={g.id} g={g} roles={roles} isAdmin={isAdmin} />)}
          </div>
        )}
        {isAdmin ? (
          <div className="row gap-2 center">
            <Btn sm variant="primary" disabled={pending} onClick={create}>Create token</Btn>
            <Err e={error} />
          </div>
        ) : ADMIN_NOTE}
      </div>
    </Card>
  );
}
