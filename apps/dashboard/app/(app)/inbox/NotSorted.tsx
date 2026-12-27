"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Card, CardHead, Dropdown, Pill } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { errorMessage } from "@/lib/action-error";
import type { EvidenceRow, UnsortedGroup } from "@/lib/signals/evidence";
import { addEvidence, dismissEvidence, unsortEvidence } from "./evidence-actions";
import s from "./not-sorted.module.css";
import { LocalDate } from "@/components/LocalDate";

export type RequestOption = { shortId: string; title: string };

/**
 * Reviews, tester notes and public posts that no one has sorted yet, grouped
 * by app version. Each one (or a whole version) goes onto a request as
 * evidence, or is dismissed. Renders nothing when everything is sorted.
 */
export function NotSorted({ total, groups, requests, canWrite }: {
  total: number;
  groups: UnsortedGroup[];
  requests: RequestOption[];
  canWrite: boolean;
}) {
  if (total === 0) return null;
  return (
    <Card id="not-sorted">
      <CardHead title={`Reviews and posts · ${total}`} />
      <div>
        {groups.map((g) => <Group key={g.key} group={g} requests={requests} canWrite={canWrite} />)}
      </div>
    </Card>
  );
}

function Group({ group, requests, canWrite }: { group: UnsortedGroup; requests: RequestOption[]; canWrite: boolean }) {
  const [open, setOpen] = useState(false);
  const shown = open ? group.rows : group.rows.slice(0, 2);
  const more = group.total - shown.length;
  return (
    <section className={s.group} aria-label={group.label}>
      <header className={s.head}>
        <h4 className={s.label}>{group.label}<span className={s.count}>{group.total}</span></h4>
        {canWrite && group.total > 1 && <Sort pick={{ group: group.key }} requests={requests} count={group.total} />}
      </header>
      <ul className={s.list}>
        {shown.map((r) => <Row key={r.id} row={r} requests={requests} canWrite={canWrite} />)}
      </ul>
      {more > 0 && !open && group.rows.length > shown.length && (
        <button type="button" className={s.more} onClick={() => setOpen(true)}>Show more</button>
      )}
    </section>
  );
}

function Row({ row, requests, canWrite }: { row: EvidenceRow; requests: RequestOption[]; canWrite: boolean }) {
  return (
    <li className={s.row}>
      <div className={s.meta}>
        <Pill>{row.source}</Pill>
        {row.rating != null && <span className={s.stars} aria-label={`${row.rating} of 5 stars`}>{"★".repeat(row.rating)}{"☆".repeat(Math.max(0, 5 - row.rating))}</span>}
        {row.beta && <Pill variant="muted">Beta</Pill>}
        <LocalDate className="text-xs muted" at={row.atIso} />
        {row.url && <a className="text-xs" href={row.url} target="_blank" rel="noopener noreferrer">Open</a>}
      </div>
      <p className={s.text}>{row.title ? <strong>{withStop(row.title)} </strong> : null}{row.text}</p>
      {canWrite && <Sort pick={{ ids: [row.id] }} requests={requests} count={1} small />}
    </li>
  );
}

// A title as a lead-in: "Search." but "Read receipts?" as it is.
export const withStop = (t: string) => (/[.!?…]$/.test(t.trim()) ? t.trim() : `${t.trim()}.`);

// "Add to request" (a searchable pick) and "Dismiss", for one review or a whole version.
function Sort({ pick, requests, count, small }: { pick: { ids?: string[]; group?: string }; requests: RequestOption[]; count: number; small?: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const what = count === 1 ? "it" : `all ${count}`;

  const add = (shortId: string) => start(async () => {
    const r = await addEvidence(pick, shortId);
    if (!r.ok) { toast.show({ message: errorMessage(r.error), tone: "error" }); return; }
    router.refresh();
    toast.show({ message: r.count === 1 ? `Added to ${shortId}.` : `Added ${r.count} to ${shortId}.` });
  });

  const dismiss = () => start(async () => {
    const r = await dismissEvidence(pick);
    if (!r.ok) { toast.show({ message: errorMessage(r.error), tone: "error" }); return; }
    router.refresh();
    const ids = r.ids ?? [];
    toast.show({
      message: r.count === 1 ? "Dismissed." : `Dismissed ${r.count}.`,
      action: ids.length ? { label: "Undo", onClick: () => { unsortEvidence(ids).then(() => router.refresh()); } } : undefined,
    });
  });

  return (
    <div className={small ? s.sortSmall : s.sort}>
      <Dropdown
        ariaLabel={count === 1 ? "Add to request" : `Add ${what} to request`}
        placeholder={count === 1 ? "Add to request" : `Add ${what} to request`}
        size="sm"
        searchable
        value={null}
        disabled={pending}
        onChange={add}
        options={requests.map((q) => ({ value: q.shortId, label: `${q.shortId} ${q.title}` }))}
      />
      <Btn sm variant="ghost" onClick={dismiss} disabled={pending}>{count === 1 ? "Dismiss" : `Dismiss ${what}`}</Btn>
    </div>
  );
}
