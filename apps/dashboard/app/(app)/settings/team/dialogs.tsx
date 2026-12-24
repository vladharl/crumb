"use client";

import { useState } from "react";
import { Avatar, Btn, DatePicker, Dropdown, Field, Ic, Pill, Switch } from "@crumb/ui";
import { GROUPS, permName, PERMISSIONS, permission, permWord, type Permission } from "@/lib/permissions";
import { LENGTHS, periodLabel, type MemberView, type RequestView, type ReviewView, type RoleView, type TeamView } from "@/lib/team/types";
import { addRole, answerRequest, askForAccess, changeRole, decideAccess, giveExtra, inviteTeammate, removeMember, type InviteResult } from "./actions";
import { active, Cancel, day, extraFor, Fact, first, givable, has, Modal, PermName, roleOf, saveCsv, useRun } from "./parts";
import s from "./team.module.css";

type P = { view: TeamView; onClose: () => void };
const lengths = LENGTHS.map((l) => ({ value: l.value, label: l.label }));
const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
const inWords = (list: string[]) => new Intl.ListFormat("en", { type: "conjunction" }).format(list);

/** What a role can do, in a few lines. */
export function RoleSummary({ role }: { role: RoleView }) {
  const on = (g: number) => PERMISSIONS.filter((p) => p.group === g);
  return (
    <div className="col gap-3">
      <Fact name={GROUPS[0]}>{on(0).filter((p) => "level" in p || role.allow.includes(p.key)).map((p) => ("level" in p ? `${p.label}: ${permWord(p.key, role.allow.includes(p.key)).toLowerCase()}` : p.label)).join(", ")}</Fact>
      <Fact name={GROUPS[1]}>
        <span className={s.marks}>
          {on(1).map((p) => { const y = role.allow.includes(p.key); return <span key={p.key} className={y ? "" : s.off}><span role="img" aria-label={y ? "Yes:" : "No:"}>{y ? "✓" : "✕"}</span> {p.label}</span>; })}
        </span>
      </Fact>
      <Fact name={GROUPS[2]}>{on(2).filter((p) => role.allow.includes(p.key)).map((p) => p.label).join(", ") || "Nothing"}</Fact>
    </div>
  );
}

export function InviteDialog({ view, onClose, onNewRole }: P & { onNewRole: (from: string) => void }) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState("viewer");
  const [ends, setEnds] = useState("");
  const [sent, setSent] = useState<Extract<InviteResult, { ok: true }> | null>(null);
  const { run, busy, error } = useRun();
  if (sent) return <LinkDialog sent={sent} onClose={onClose} />;
  const picked = view.roles.find((r) => r.key === role)!;
  return (
    <Modal title="Invite" onClose={onClose} error={error} foot={<>
      <Cancel onClick={onClose} busy={busy} />
      <Btn variant="primary" disabled={busy || !email.trim() || !name.trim()} onClick={() => run(() => inviteTeammate({ email, name, role, ends }), null, (r) => setSent(r as Extract<InviteResult, { ok: true }>))}>{busy ? "Sending…" : "Send invite"}</Btn>
    </>}>
      <div className={s.two}>
        <Field label="Email"><input className="input" type="email" autoFocus aria-label="Email" placeholder="name@company.com" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="Name"><input className="input" aria-label="Name" placeholder="First Last" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Role"><Dropdown ariaLabel="Role" value={role} options={givable(view).map((r) => ({ value: r.key, label: r.name }))} onChange={(r) => { setRole(r); if (r === "owner") setEnds(""); }} /></Field>
        <Field label="Access ends"><DatePicker ariaLabel="Access ends" placeholder="Never" value={ends} min={tomorrow()} clearable disabled={role === "owner"} onChange={setEnds} /></Field>
      </div>
      <RoleSummary role={picked} />
      <button type="button" className={s.link} onClick={() => onNewRole(role)}>Make a new role from {picked.name}</button>
    </Modal>
  );
}

/** The link someone joins with, once. */
export function LinkDialog({ sent, onClose }: { sent: Extract<InviteResult, { ok: true }>; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <Modal title={sent.emailed ? "Invite sent" : "Send them this link"} onClose={onClose} foot={<Btn variant="primary" onClick={onClose}>Done</Btn>}>
      <p className="text-sm" style={{ margin: 0 }}>
        {sent.emailed ? `${sent.email} has it by email.` : `We couldn't email ${sent.email}.`} The link signs them in and works for 7 days.
      </p>
      <div className={s.linkBox}>
        <span className="mono text-xs">{sent.link}</span>
        <Btn sm icon={<Ic.copy style={{ width: 11, height: 11 }} />} onClick={() => navigator.clipboard.writeText(sent.link).then(() => setCopied(true)).catch(() => {})}>{copied ? "Copied" : "Copy"}</Btn>
      </div>
    </Modal>
  );
}

/** `review`: the change is this quarter's answer for the person. */
export function RoleDialog({ view, m, to, review, onClose }: P & { m: MemberView; to?: string; review?: boolean }) {
  const [key, setKey] = useState(to ?? "");
  const [extra, setExtra] = useState("");
  const { run, busy, error } = useRun();
  const now = roleOf(view, m);
  const next = view.roles.find((r) => r.key === key);
  const lose = next ? now.allow.filter((p) => !next.allow.includes(p) && !extraFor(m, p)) : [];
  const get = next ? next.allow.filter((p) => !has(view, m, p)) : [];
  const ask = !review && m.extra.length > 0 && key !== "owner";
  const ready = !!next && key !== m.roleKey && (!ask || !!extra);
  return (
    <Modal title={next && to ? `Change ${m.name} to ${next.name}?` : `Change ${first(m.name)}'s role`} onClose={onClose} error={error} foot={<>
      <Cancel onClick={onClose} busy={busy} />
      <Btn variant="primary" disabled={busy || !ready} onClick={() => run(() => (review ? decideAccess(m.id, `role:${key}`) : changeRole(m.id, key, extra === "take")), `${m.name} is now ${next!.name}`, onClose)}>{next ? `Change to ${next.name}` : "Change role"}</Btn>
    </>}>
      <Fact name="Now">{now.name}{m.group ? `, set by the group ${m.group}` : ""}</Fact>
      {!to && <Field label="New role"><Dropdown ariaLabel="New role" placeholder="Pick one" value={key || null} options={givable(view, m).filter((r) => r.key !== m.roleKey).map((r) => ({ value: r.key, label: r.name }))} onChange={setKey} /></Field>}
      {lose.length > 0 && <Fact name={`${first(m.name)} loses`}>{lose.map(permName).join(", ")}</Fact>}
      {get.length > 0 && <Fact name={`${first(m.name)} gets`}>{get.map(permName).join(", ")}</Fact>}
      {ask && <Field label={`Extra access: ${m.extra.map((x) => permName(x.perm) + (x.until ? ` until ${day(x.until)}` : "")).join(", ")}`}>
        <Dropdown ariaLabel="Extra access" placeholder="Pick one" value={extra || null} options={[{ value: "keep", label: "Keep it" }, { value: "take", label: "Take it back" }]} onChange={setExtra} />
      </Field>}
      {m.group && <Fact name="After">The group {m.group} no longer changes this role. You can give the role back to the group later.</Fact>}
    </Modal>
  );
}

export function ExtraDialog({ view, m, onClose }: P & { m: MemberView }) {
  const [perm, setPerm] = useState("");
  const [len, setLen] = useState("7");
  const { run, busy, error } = useRun();
  const options = view.mine.filter((p) => !has(view, m, p)).map((p) => ({ value: p, label: permName(p) }));
  return (
    <Modal title={`More access for ${m.name}`} onClose={onClose} error={error} foot={<>
      <Cancel onClick={onClose} busy={busy} />
      <Btn variant="primary" disabled={busy || !perm} onClick={() => run(() => giveExtra(m.id, perm, len), `${m.name} has it now`, onClose)}>Give access</Btn>
    </>}>
      <div className={s.two}>
        <Field label="Access"><Dropdown ariaLabel="Access" placeholder="Pick one" value={perm || null} options={options} onChange={setPerm} /></Field>
        <Field label="For how long"><Dropdown ariaLabel="For how long" value={len} options={lengths} onChange={setLen} /></Field>
      </div>
    </Modal>
  );
}

export function ApproveDialog({ view, q, onClose }: P & { q: RequestView }) {
  const { run, busy, error } = useRun();
  const m = view.members.find((x) => x.id === q.memberId);
  if (!m) return null;
  const end = q.days ? day(new Date(Date.now() + q.days * 86_400_000).toISOString()) : "No end date";
  return (
    <Modal title={`Give ${q.name} “${permName(q.perm)}”?`} onClose={onClose} error={error} foot={<>
      <Cancel onClick={onClose} busy={busy} />
      <Btn variant="primary" disabled={busy} onClick={() => run(() => answerRequest(q.id, true), `${q.name} has it now`, onClose)}>Give access</Btn>
    </>}>
      <Fact name="Ends">{end}</Fact>
      {permission(q.perm).hint && <Fact name="What it does">{permission(q.perm).hint}</Fact>}
      {(m.keys.length > 0 || m.apps.length > 0) && <Fact name="Also gets it">{[...m.keys.map((k) => `${k} (API key)`), ...m.apps].join(", ")}</Fact>}
      <Fact name="Role">Stays {roleOf(view, m).name}</Fact>
    </Modal>
  );
}

export function RemoveDialog({ view, m, onClose, onGone }: P & { m: MemberView; onGone: () => void }) {
  const [to, setTo] = useState("");
  const { run, busy, error } = useRun();
  const heirs = active(view).filter((x) => x.id !== m.id && !x.pending && has(view, x, "requests.edit"));
  return (
    <Modal title={`Remove ${m.name}?`} onClose={onClose} error={error} foot={<>
      <Cancel onClick={onClose} busy={busy} />
      <Btn variant="danger" disabled={busy || (m.openRequests > 0 && !to)} onClick={() => run(() => removeMember(m.id, to === "nobody" ? "" : to), `${m.name} removed`, onGone)}>Remove</Btn>
    </>}>
      <Fact name="Stops now">
        They are signed out on every device.
        {m.keys.length > 0 && <><br />{m.keys.length === 1 ? "API key" : "API keys"}: {m.keys.join(", ")}. Anything that uses {m.keys.length === 1 ? "it" : "them"} stops working.</>}
        {m.apps.length > 0 && <><br />Apps that act as {first(m.name)}: {m.apps.join(", ")}</>}
      </Fact>
      {m.openRequests > 0 && <Field label={`Who gets their ${m.openRequests} open ${m.openRequests === 1 ? "request" : "requests"}`}>
        <Dropdown ariaLabel="Who gets their open requests" placeholder="Pick a person" value={to || null} searchable={heirs.length > 8} options={[...heirs.map((x) => ({ value: x.id, label: x.name })), { value: "nobody", label: "Nobody yet" }]} onChange={setTo} />
      </Field>}
      {(m.group || m.wasGroup) && <Fact name="Your identity provider">Take them out of the group {m.group ?? m.wasGroup} too, or it can add them back.</Fact>}
    </Modal>
  );
}

export function NewRoleDialog({ view, from, onClose, onMade }: P & { from: string; onMade: () => void }) {
  const bases = view.roles.filter((r) => r.key !== "owner");
  const start = bases.some((r) => r.key === from) ? from : "viewer";
  const mine = (key: string) => new Set(view.roles.find((r) => r.key === key)!.allow.filter((p) => view.mine.includes(p)));
  const [name, setName] = useState("");
  const [base, setBase] = useState(start);
  const [allow, setAllow] = useState<Set<Permission>>(() => mine(start));
  const { run, busy, error } = useRun();
  const set = (p: Permission, on: boolean) => setAllow((a) => { const n = new Set(a); if (on) n.add(p); else n.delete(p); return n; });
  return (
    <Modal title="New role" onClose={onClose} error={error} wide foot={<>
      <Cancel onClick={onClose} busy={busy} />
      <Btn variant="primary" disabled={busy || !name.trim()} onClick={() => run(() => addRole(name, [...allow]), `${name.trim()} added`, onMade)}>Add role</Btn>
    </>}>
      <div className={s.two}>
        <Field label="Name"><input className="input" autoFocus aria-label="Role name" placeholder="Account manager" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Start from"><Dropdown ariaLabel="Start from" value={base} options={bases.map((r) => ({ value: r.key, label: r.name }))} onChange={(b) => { setBase(b); setAllow(mine(b)); }} /></Field>
      </div>
      <div className={s.groups}>
        {GROUPS.map((g, i) => (
          <section key={g}>
            <h3>{g}</h3>
            {PERMISSIONS.filter((p) => p.group === i).map((p) => (
              <div key={p.key} className={s.pick}>
                <PermName p={p.key} />
                <PermControl p={p.key} on={allow.has(p.key)} disabled={!view.mine.includes(p.key)} label={p.label} onChange={(on) => set(p.key, on)} />
              </div>
            ))}
          </section>
        ))}
      </div>
    </Modal>
  );
}

/** See or Edit for a page, a switch for the rest. */
export function PermControl({ p, on, disabled, label, onChange }: { p: Permission; on: boolean; disabled?: boolean; label: string; onChange: (on: boolean) => void }) {
  return permission(p).level
    ? <Dropdown size="sm" ariaLabel={label} disabled={disabled} value={on ? "edit" : "see"} options={[{ value: "see", label: "See" }, { value: "edit", label: "Edit" }]} onChange={(v) => onChange(v === "edit")} />
    : <Switch on={on} disabled={disabled} label={label} onClick={() => onChange(!on)} />;
}

export type RoleChange = { perm: Permission; on: boolean };
/** Who a change to a role reaches: not the people who have it some other way. */
export const reached = (view: TeamView, role: RoleView, p: Permission) => active(view).filter((m) => m.roleKey === role.key && !extraFor(m, p));

export function SaveRoleDialog({ view, role, changes, busy, error, onSave, onClose }: P & { role: RoleView; changes: RoleChange[]; busy: boolean; error: string | null; onSave: () => void }) {
  return (
    <Modal title={`Save changes to ${role.name}?`} onClose={onClose} error={error} foot={<>
      <Cancel onClick={onClose} busy={busy}>Back</Cancel>
      <Btn variant="primary" disabled={busy} onClick={onSave}>Save</Btn>
    </>}>
      {changes.map((c) => {
        const who = reached(view, role, c.perm).map((m) => m.name);
        return (
          <Fact key={c.perm} name={permission(c.perm).label}>
            <b className={c.on ? s.up : s.down}>{permission(c.perm).level ? `${permWord(c.perm, !c.on)} to ${permWord(c.perm, c.on)}` : c.on ? "On" : "Off"}</b><br />
            <span className="muted">{who.length ? `${inWords(who)} ${who.length === 1 ? (c.on ? "gets" : "loses") : c.on ? "get" : "lose"} it` : "Changes nobody's access"}</span>
          </Fact>
        );
      })}
    </Modal>
  );
}

export const why = (view: TeamView, m: MemberView, p: Permission) => {
  const x = extraFor(m, p);
  return x ? `Added by ${x.by} on ${day(x.at)}${x.until ? `, until ${day(x.until)}` : ""}` : `Role ${roleOf(view, m).name}${m.group ? `, group ${m.group}` : ""}`;
};

export function WhoDialog({ view, p, onClose, onOpen }: P & { p: Permission; onOpen: (id: string) => void }) {
  const list = active(view).filter((m) => has(view, m, p));
  return (
    <Modal title={`${permName(p)} · ${list.length}`} onClose={onClose} foot={list.length > 0 && <Btn onClick={() => saveCsv(`who-can-${p.replace(".", "-")}.csv`, [["Name", "Email", "Role", "Why"], ...list.map((m) => [m.name, m.email, roleOf(view, m).name, why(view, m, p)])])}>Download</Btn>}>
      <div className={s.box}>
        {list.map((m) => (
          <div key={m.id} className={s.line}>
            <Avatar>{m.initials}</Avatar>
            <span className={s.grow}><button type="button" className={s.name} onClick={() => onOpen(m.id)}>{m.name}</button><br /><span className="text-xs muted">{why(view, m, p)}</span></span>
          </div>
        ))}
        {!list.length && <div className={s.line}><span className="muted">Nobody</span></div>}
      </div>
    </Modal>
  );
}

const DID = { keep: "Kept", change: "Changed", remove: "Removed" } as const;
export function RecordDialog({ r, onClose }: { r: ReviewView; onClose: () => void }) {
  const what = (x: ReviewView["rows"][number]) => (x.decision === "change" ? `Changed from ${x.from ?? "another role"}` : DID[x.decision]);
  return (
    <Modal title={`Access review, ${periodLabel(r.period)}`} onClose={onClose} wide foot={<Btn onClick={() => saveCsv(`access-review-${r.period.toLowerCase()}.csv`, [
      ["Name", "Email", "Role", "Set by", "Access", "Decision", "Decided by", "Decided on", "Note"],
      ...r.rows.map((x) => [x.name, x.email, x.role, x.source, x.access.join("; "), what(x), x.by, x.at.slice(0, 10), x.note ?? ""]),
    ])}>Download</Btn>}>
      <p className="text-sm muted" style={{ margin: 0 }}>Finished by {r.finishedBy} on {day(r.finishedAt)}</p>
      <div className={s.box}>
        {r.rows.map((x) => (
          <div key={x.email} className={s.line}>
            <span className={s.grow}><b>{x.name}</b> <span className="muted">{x.role}</span><br /><span className="text-xs muted">{x.access.join(", ") || "Sees everyday pages only"}</span></span>
            <span className={s.verdict}><Pill variant={x.decision === "keep" ? "green" : x.decision === "remove" ? "rust" : "amber"}>{what(x)}</Pill><span className="text-xs muted">{x.by}, {day(x.at)}{x.note ? <><br />“{x.note}”</> : null}</span></span>
          </div>
        ))}
      </div>
    </Modal>
  );
}

export function AskDialog({ p, to, onClose }: { p: Permission; to: string[]; onClose: () => void }) {
  const [len, setLen] = useState("7");
  const [text, setText] = useState("");
  const { run, busy, error } = useRun();
  return (
    <Modal title={`Ask for “${permName(p)}”`} onClose={onClose} error={error} foot={<>
      <Cancel onClick={onClose} busy={busy} />
      <Btn variant="primary" disabled={busy || !text.trim()} onClick={() => run(() => askForAccess(p, len, text), "Sent", onClose)}>Send</Btn>
    </>}>
      <Field label="What for"><input className="input" autoFocus aria-label="What for" maxLength={300} placeholder="Renewal call with Acme" value={text} onChange={(e) => setText(e.target.value)} /></Field>
      <div className={s.two}>
        <Field label="For how long"><Dropdown ariaLabel="For how long" value={len} options={lengths} onChange={setLen} /></Field>
        {to.length > 0 && <Fact name="Goes to">{inWords(to)}</Fact>}
      </div>
    </Modal>
  );
}
