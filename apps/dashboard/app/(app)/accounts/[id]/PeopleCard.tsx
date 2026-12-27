"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { Avatar, Btn, Card, CardHead, Ic, Pill, SkeletonLine, StatusPill, type Status } from "@crumb/ui";
import { Dialog } from "@/components/Dialog";
import { CUSTOMER_LANGS, LANG_NAMES } from "@/lib/email/customer-i18n";
import type { PersonDetails } from "@/lib/person";
import { formatDate } from "@/lib/timefmt";
import { LangPick } from "./LangPick";
import { UnblockButton } from "./UnblockButton";
import { getPerson } from "./people-actions";

export type PersonRow = { id: string; name: string; initials: string; role: string; blocked: boolean; count: number };

const SHOWN = 5;
const roleName = (role: string) => (role === "admin" ? "Admin" : "Member");

export function PeopleCard({ people, canEdit, canUnblock }: { people: PersonRow[]; canEdit: boolean; canUnblock: boolean }) {
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<PersonRow | null>(null);
  return (
    <Card>
      <CardHead title="People" />
      <div className="card-body col gap-1">
        {people.length === 0 && <span className="text-sm muted">Nobody yet.</span>}
        {(all ? people : people.slice(0, SHOWN)).map(p => (
          <div key={p.id} className="row gap-2 center">
            <button type="button" className="person-row" aria-haspopup="dialog" onClick={() => setOpen(p)}>
              <Avatar size="sm">{p.initials}</Avatar>
              <span className="col grow" style={{ minWidth: 0 }}>
                <span className="fw-med text-sm truncate">{p.name}</span>
                <span className="row gap-2 center">
                  <span className="text-xs muted">{roleName(p.role)}</span>
                  {p.blocked && <Pill variant="rust" title="Marked as spam: their new feedback and email replies are turned away.">Blocked</Pill>}
                </span>
              </span>
              <span className="text-xs muted">{p.count} {p.count === 1 ? "request" : "requests"}</span>
              <Ic.chevR style={{ width: 12, height: 12, color: "var(--mute)", flexShrink: 0 }} />
            </button>
            {p.blocked && canUnblock && <UnblockButton accountUserId={p.id} name={p.name} />}
          </div>
        ))}
        {!all && people.length > SHOWN && (
          <Btn sm variant="ghost" style={{ alignSelf: "flex-start", marginLeft: -10 }} onClick={() => setAll(true)}>Show all {people.length}</Btn>
        )}
      </div>
      {open && <PersonDialog row={open} canEdit={canEdit} onClose={() => setOpen(null)} />}
    </Card>
  );
}

// "23 Dec, 8:31 PM", in the reader's own time zone: this only renders after a click.
const when = (iso: string | null) => iso === null ? <span className="muted">Not recorded</span>
  : `${formatDate(iso)}, ${new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="person-fact"><dt className="muted">{label}</dt><dd>{children}</dd></div>;
}

function PersonDialog({ row, canEdit, onClose }: { row: PersonRow; canEdit: boolean; onClose: () => void }) {
  const [p, setP] = useState<PersonDetails | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    getPerson(row.id).catch(() => null).then(r => { if (live) { if (r?.ok) setP(r.person); else setFailed(true); } });
    return () => { live = false; };
  }, [row.id]);

  return (
    <Dialog labelledBy="person-name" onClose={onClose} className="sheet">
      <div className="card-head">
        <span className="row gap-3 center grow" style={{ minWidth: 0 }}>
          <Avatar>{row.initials}</Avatar>
          <span className="col" style={{ minWidth: 0 }}>
            <span id="person-name" className="serif truncate" style={{ fontSize: 18 }}>{row.name}</span>
            <span className="text-xs muted">{roleName(row.role)}</span>
          </span>
        </span>
        <Btn variant="ghost" className="icon-only" aria-label="Close" onClick={onClose}><Ic.x style={{ width: 14, height: 14 }} /></Btn>
      </div>
      <div className="card-body col gap-5">
        {failed ? <p className="text-sm muted" style={{ margin: 0 }} role="alert">Couldn&apos;t load this person. Close this and try again.</p>
          : !p ? <div className="col gap-4" role="status" aria-label="Loading">{[70, 55, 60, 50].map(w => <SkeletonLine key={w} width={`${w}%`} />)}</div>
          : <>
            <dl className="person-facts text-sm">
              {p.email && <Row label="Email"><a href={`mailto:${p.email}`}>{p.email}</a></Row>}
              {p.phone && <Row label="Phone">{p.phone}</Row>}
              {p.crumb
                ? <><Row label="Joined">{when(p.crumb.joinedAt)}</Row><Row label="Last sign-in">{when(p.crumb.lastSignInAt)}</Row></>
                : <Row label="Added">{when(p.addedAt)}</Row>}
              <Row label="Last seen">{when(p.lastSeenAt)}</Row>
              <Row label="Last wrote in">{p.lastWroteAt ? when(p.lastWroteAt) : <span className="muted">Never</span>}</Row>
              {p.email && (
                <Row label="Email language">
                  {canEdit ? <LangPick accountUserId={p.id} name={p.name} value={p.locale} />
                    : CUSTOMER_LANGS.find(l => l === p.locale) ? LANG_NAMES[p.locale as keyof typeof LANG_NAMES] : p.locale ?? "Auto"}
                </Row>
              )}
            </dl>
            <PersonList title="Requests" none="No requests yet." rows={p.requests.map(r => ({ key: r.shortId, ...r, end: <StatusPill status={r.status as Status} plain={r.status === "open"} /> }))} />
            {p.replays.length > 0 && (
              <PersonList title="Session replays" none="" rows={p.replays.map(r => ({ key: r.id, ...r, end: <span className="text-xs muted">{when(r.startedAt)}</span> }))} />
            )}
          </>}
      </div>
    </Dialog>
  );
}

function PersonList({ title, none, rows }: { title: string; none: string; rows: { key: string; shortId: string; title: string; end: ReactNode }[] }) {
  return (
    <section className="col gap-1">
      <h3 className="field-label" style={{ margin: 0 }}>{title} · {rows.length}</h3>
      {rows.length === 0 && <span className="text-sm muted">{none}</span>}
      {rows.map(r => (
        <Link key={r.key} href={`/thread/${encodeURIComponent(r.shortId)}`} className="person-row">
          <span className="mono text-xs muted">{r.shortId}</span>
          <span className="text-sm truncate grow" style={{ minWidth: 0 }}>{r.title}</span>
          {r.end}
        </Link>
      ))}
    </section>
  );
}
