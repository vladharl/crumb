"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Avatar, Btn, DatePicker, Dropdown, Pill } from "@crumb/ui";
import { GROUPS, permName, PERMISSIONS, type Permission } from "@/lib/permissions";
import { lengthLabel, type MemberView, type RequestView, type ReviewView, type TeamView as View } from "@/lib/team/types";
import { answerRequest, changeRole, giveRoleBack, resendInvite, setEndDate, takeExtra } from "./actions";
import { ApproveDialog, ExtraDialog, InviteDialog, LinkDialog, NewRoleDialog, RecordDialog, RemoveDialog, RoleDialog, WhoDialog } from "./dialogs";
import { day, daysSince, extraFor, first, givable, has, PermName, Problem, roleOf, saveCsv, seen, source, useRun } from "./parts";
import { ReviewTab } from "./ReviewTab";
import { RolesTab } from "./RolesTab";
import s from "./team.module.css";

const TABS = [["people", "People"], ["roles", "Roles and permissions"], ["review", "Access review"], ["history", "History"]] as const;
type Tab = (typeof TABS)[number][0];

type Open =
  | { d: "invite" } | { d: "newrole"; from: string } | { d: "role"; m: MemberView; to?: string; review?: boolean } | { d: "extra"; m: MemberView } | { d: "remove"; m: MemberView }
  | { d: "approve"; q: RequestView } | { d: "who"; p: Permission } | { d: "record"; r: ReviewView } | { d: "link"; sent: { ok: true; id: string; link: string; email: string; emailed: boolean } };
export type OpenDialog = (o: Open) => void;

const FILTERS: Array<[string, string, (v: View, m: MemberView, now: string) => boolean]> = [
  ["all", "Everyone", () => true],
  ["sensitive", "Has sensitive data", (v, m) => PERMISSIONS.some((p) => p.group === 1 && has(v, m, p.key))],
  ["admin", "Has admin access", (v, m) => PERMISSIONS.some((p) => p.group === 2 && has(v, m, p.key))],
  ["extra", "Has extra access", (_, m) => m.extra.length > 0],
  ["ends", "Access has an end date", (_, m) => !!m.endsAt],
  ["old", "Not signed in for 90 days", (_, m, now) => !m.off && !!m.seen && daysSince(m.seen, now) >= 90],
  ["outside", "Outside your company", (_, m) => m.outside],
];

/** `now` is the server's clock, so both renders count the same days. */
export function TeamView({ view, now }: { view: View; now: string }) {
  const router = useRouter();
  const q = useSearchParams();
  const tab = (TABS.find(([t]) => t === q.get("tab"))?.[0] ?? "people") as Tab;
  const person = view.members.find((m) => m.id === q.get("person"));
  const [open, setOpen] = useState<Open | null>(null);
  const [picked, setEditing] = useState<string | null>(null);
  const editing = view.roles.some((r) => r.key === picked) ? picked : null;
  const myRole = view.members.find((m) => m.id === view.me)?.roleKey;
  const close = () => setOpen(null);
  const go = (tab: Tab, person?: string) => {
    setEditing(null);
    const p = new URLSearchParams();
    if (tab !== "people") p.set("tab", tab);
    if (person) p.set("person", person);
    window.history.pushState(null, "", p.size ? `?${p}` : window.location.pathname);
  };

  // ⌘K's "Invite a teammate" (and the setup checklist) land on ?invite=1:
  // open the form, then drop the param so a reload doesn't open it again.
  const asked = q.get("invite") === "1";
  useEffect(() => {
    if (!asked) return;
    if (!view.readOnly) setOpen({ d: "invite" });
    router.replace(window.location.pathname, { scroll: false });
  }, [asked, view.readOnly, router]);

  return (
    <div className="col gap-4">
      {!view.readOnly && view.requests.filter((r) => r.memberId !== view.me).map((r) => <Ask key={r.id} q={r} canGive={view.mine.includes(r.perm)} onApprove={() => setOpen({ d: "approve", q: r })} />)}
      <div className={s.bar}>
        <div className={`seg ${s.tabs}`} role="tablist" aria-label="Team & roles">
          {TABS.map(([t, label]) => <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => go(t)}>{label}</button>)}
        </div>
        {!view.readOnly && <span className={s.acts}>
          {tab === "roles" && !editing && <>
            <Dropdown ariaLabel="Edit a role" placeholder="Edit a role" value={null} options={view.roles.filter((r) => r.key !== "owner" && r.key !== myRole).map((r) => ({ value: r.key, label: r.name }))} onChange={setEditing} />
            <Btn onClick={() => setOpen({ d: "newrole", from: "viewer" })}>New role</Btn>
          </>}
          <Btn variant="primary" onClick={() => setOpen({ d: "invite" })}>Invite</Btn>
        </span>}
      </div>
      {tab === "people" && (person ? <Person view={view} m={person} now={now} onBack={() => go("people")} open={setOpen} /> : <People view={view} now={now} onOpen={(id) => go("people", id)} />)}
      {tab === "roles" && <RolesTab key={editing} view={view} open={setOpen} editing={editing} onStop={() => setEditing(null)} />}
      {tab === "review" && <ReviewTab view={view} now={now} open={setOpen} onPerson={(id) => go("people", id)} />}
      {tab === "history" && <History view={view} open={setOpen} />}

      {open?.d === "invite" && <InviteDialog view={view} onClose={close} onNewRole={(from) => setOpen({ d: "newrole", from })} />}
      {open?.d === "newrole" && <NewRoleDialog view={view} from={open.from} onClose={close} onMade={() => { close(); go("roles"); }} />}
      {open?.d === "role" && <RoleDialog view={view} m={open.m} to={open.to} review={open.review} onClose={close} />}
      {open?.d === "extra" && <ExtraDialog view={view} m={open.m} onClose={close} />}
      {open?.d === "remove" && <RemoveDialog view={view} m={open.m} onClose={close} onGone={() => { close(); go("people"); }} />}
      {open?.d === "approve" && <ApproveDialog view={view} q={open.q} onClose={close} />}
      {open?.d === "who" && <WhoDialog view={view} p={open.p} onClose={close} onOpen={(id) => { close(); go("people", id); }} />}
      {open?.d === "record" && <RecordDialog r={open.r} onClose={close} />}
      {open?.d === "link" && <LinkDialog sent={open.sent} onClose={close} />}
    </div>
  );
}

function Ask({ q, canGive, onApprove }: { q: RequestView; canGive: boolean; onApprove: () => void }) {
  const { run, busy, error } = useRun();
  return (
    <div className={s.ask}>
      <span className={s.grow}>
        <b>{q.name}</b> asks for <b>{permName(q.perm)}</b>, {lengthLabel(q.days).toLowerCase()}<br />
        <span className="text-sm">{q.why}</span>
        <Problem>{error}</Problem>
      </span>
      <span className={s.acts}>
        <Btn sm disabled={busy} onClick={() => run(() => answerRequest(q.id, false), "Declined")}>Decline</Btn>
        {canGive ? <Btn sm variant="primary" disabled={busy} onClick={onApprove}>Approve</Btn> : <span className="text-xs">You don&apos;t have it to give</span>}
      </span>
    </div>
  );
}

function People({ view, now, onOpen }: { view: View; now: string; onOpen: (id: string) => void }) {
  const [text, setText] = useState("");
  const [filter, setFilter] = useState("all");
  const ok = FILTERS.find(([k]) => k === filter)![2];
  const needle = text.trim().toLowerCase();
  const list = view.members.filter((m) => ok(view, m, now) && (!needle || `${m.name} ${m.email} ${roleOf(view, m).name} ${source(m)}`.toLowerCase().includes(needle)));
  return (
    <>
      {view.members.length > 5 && <div className={s.find}>
        <input className="input" type="search" placeholder="Search people" aria-label="Search people" value={text} onChange={(e) => setText(e.target.value)} />
        <Dropdown ariaLabel="Show" value={filter} options={FILTERS.map(([value, label]) => ({ value, label }))} onChange={setFilter} />
      </div>}
      <div className={`card ${s.card}`}>
        {list.map((m) => (
          <button key={m.id} type="button" className={s.person} onClick={() => onOpen(m.id)}>
            <Avatar>{m.initials}</Avatar>
            <span className={s.who}><span className={s.name}>{m.name}</span>{m.id === view.me && <span className="text-xs muted"> you</span>}<br /><span className="text-xs muted">{m.email}</span></span>
            <span className={s.tags}>
              {m.extra.map((x) => <Pill key={x.perm} variant="amber">+ {permName(x.perm)}{x.until ? ` until ${day(x.until)}` : ""}</Pill>)}
              {m.endsAt && !m.off && <Pill variant="amber">Ends {day(m.endsAt)}</Pill>}
            </span>
            <span className={`text-xs muted ${s.from}`}>{source(m)}</span>
            <span className={`text-xs muted ${s.seen}`}>{seen(m, now)}</span>
            <b className={s.role}>{roleOf(view, m).name}</b>
          </button>
        ))}
        {!list.length && <div className={s.line}><span className="muted">Nobody</span></div>}
      </div>
    </>
  );
}

function Person({ view, m, now, onBack, open }: { view: View; m: MemberView; now: string; onBack: () => void; open: OpenDialog }) {
  const { run, busy, error } = useRun();
  const role = roleOf(view, m);
  const mine = m.id === view.me;
  const locked = view.readOnly || mine || (m.roleKey === "owner" && !view.iAmOwner);
  const roles = givable(view, m);
  const history = view.history.filter((h) => h.memberId === m.id).slice(0, 6);
  const today = new Date(Date.parse(now) + 86_400_000).toISOString().slice(0, 10);
  const pick = (key: string) => {
    if (key === m.roleKey) return;
    const to = view.roles.find((r) => r.key === key)!;
    if (m.group || m.extra.length || key === "owner" || m.roleKey === "owner") open({ d: "role", m, to: key });
    else run(() => changeRole(m.id, key), `${m.name} is now ${to.name}`);
  };
  return (
    <>
      <button type="button" className={`${s.link} ${s.back}`} onClick={onBack}>‹ Everyone</button>
      <div className={`card ${s.card}`}>
        <div className={s.head}>
          <Avatar size="lg">{m.initials}</Avatar>
          <span className={s.grow}><b className="text-md">{m.name}</b><br /><span className="text-sm muted">{[m.email, seen(m, now)].filter(Boolean).join(" · ")}</span></span>
          {!locked && <span className={s.acts}>
            {m.pending && <Btn disabled={busy} onClick={() => run(() => resendInvite(m.id), null, (r) => open({ d: "link", sent: r as Extract<Open, { d: "link" }>["sent"] }))}>New invite link</Btn>}
            {m.roleKey !== "owner" && <Btn onClick={() => open({ d: "extra", m })}>Give more access</Btn>}
            <Btn onClick={() => open({ d: "remove", m })}>Remove</Btn>
          </span>}
        </div>
        <div className={s.controls}>
          <span className={s.control}><span className="muted">Role</span>
          {locked ? <b>{role.name}</b> : <Dropdown ariaLabel="Role" value={m.roleKey} disabled={busy} options={roles.map((r) => ({ value: r.key, label: r.name }))} onChange={pick} />}</span>
          {m.roleKey !== "owner" && (!locked || m.endsAt) && <span className={s.control}>
            <span className="muted">Access ends</span>
            {locked ? <b>{day(m.endsAt!)}</b> : <DatePicker ariaLabel="Access ends" placeholder="Never" clearable min={today} disabled={busy} value={m.endsAt?.slice(0, 10) ?? ""} onChange={(d) => run(() => setEndDate(m.id, d), "Saved")} />}
          </span>}
          <span className="text-sm muted">{source(m)}</span>
          {m.wasGroup && !locked && <Btn sm disabled={busy} onClick={() => run(() => giveRoleBack(m.id), `The group ${m.wasGroup} sets the role again`)}>Give back to the group</Btn>}
        </div>
        <Problem>{error}</Problem>
        {m.extra.length > 0 && <div className={s.added}>
          <h3>Added for {first(m.name)}</h3>
          {m.extra.map((x) => (
            <div key={x.perm} className={s.pick}>
              <span><PermName p={x.perm} /><br /><span className="text-xs">{x.by}, {day(x.at)}{x.until ? `, until ${day(x.until)}` : ""}</span></span>
              {!locked && <Btn sm disabled={busy} onClick={() => run(() => takeExtra(m.id, x.perm), "Taken back")}>Take back</Btn>}
            </div>
          ))}
        </div>}
        {GROUPS.map((g, i) => {
          const all = PERMISSIONS.filter((p) => p.group === i);
          const shown = all.filter((p) => has(view, m, p.key));
          const none = all.filter((p) => !shown.includes(p));
          return (
            <section key={g}>
              <h3 className={s.group}>{g}</h3>
              {shown.map((p) => {
                const x = extraFor(m, p.key);
                return (
                  <div key={p.key} className={s.perm}>
                    <PermName p={p.key} />
                    <span className="text-xs muted">{x ? `Added by ${x.by}${x.until ? `, until ${day(x.until)}` : ""}` : `Role ${role.name}${m.group ? `, group ${m.group}` : ""}`}</span>
                  </div>
                );
              })}
              {none.length > 0 && <div className={s.none}>Not allowed: {none.map((p) => p.label).join(", ")}</div>}
            </section>
          );
        })}
        {m.keys.length > 0 && <div className={s.none}>API keys: {m.keys.join(", ")}</div>}
        {m.apps.length > 0 && <div className={s.none}>Apps that act as {first(m.name)}: {m.apps.join(", ")}</div>}
        {history.length > 0 && <div className={`${s.none} text-xs`}>{history.map((h) => <div key={h.id}>{day(h.at)} · {h.by} {h.text}</div>)}</div>}
      </div>
    </>
  );
}

function History({ view, open }: { view: View; open: OpenDialog }) {
  const [who, setWho] = useState("");
  const list = view.history.filter((h) => !who || h.memberId === who);
  return (
    <div className={`card ${s.card}`}>
      <div className={s.head}>
        <span className={s.grow} />
        <Dropdown ariaLabel="Whose changes" value={who} searchable={view.members.length > 8} options={[{ value: "", label: "Everyone" }, ...view.members.map((m) => ({ value: m.id, label: m.name }))]} onChange={setWho} />
        {list.length > 0 && <Btn onClick={() => saveCsv("team-history.csv", [["When", "Who", "What"], ...list.map((h) => [h.at, h.by, h.text])])}>Download</Btn>}
      </div>
      {list.map((h) => {
        const r = h.reviewId ? view.reviews.find((x) => x.id === h.reviewId) : null;
        return (
          <div key={h.id} className={s.line}>
            <span className={`text-xs muted ${s.when}`}>{day(h.at)}, {h.at.slice(11, 16)} UTC</span>
            <span className={s.grow}><b>{h.by}</b> {h.text}</span>
            {r && <Btn sm onClick={() => open({ d: "record", r })}>Open</Btn>}
          </div>
        );
      })}
      {!list.length && <div className={s.line}><span className="muted">No changes yet</span></div>}
    </div>
  );
}
