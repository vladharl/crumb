"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Btn, Dropdown, Switch } from "@crumb/ui";
import type { DashboardSchedule } from "@crumb/db";
import { MultiPick } from "@/components/MultiPick";
import { useToast } from "@/components/toast";
import { CARDS, CARD_LIMIT, DEFAULT_CARDS, WEEKDAYS, describeQuery, hourLabel } from "@/lib/dashboards";
import { RANGES } from "@/lib/areas-range";
import { saveDashboard } from "./actions";

type Opt = { value: string; label: string };
export type EditorDashboard = { id: string; name: string; query: string; cards: string[]; shared: boolean; schedule: DashboardSchedule };

const RANGE_OPTS: Opt[] = RANGES.map(r => ({ value: r.key, label: r.label }));
const FREQ: Opt[] = [{ value: "off", label: "Don't send" }, { value: "daily", label: "Every day" }, { value: "weekly", label: "Every week" }];
const DAYS: Opt[] = WEEKDAYS.map((d, i) => ({ value: String(i), label: d }));
const HOURS: Opt[] = Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: hourLabel(h) }));

/** A filter query without its date range, so the range picker owns that. */
function stripRange(q: string): string {
  const p = new URLSearchParams(q);
  for (const k of ["t", "from", "to", "v", "split", "cmp", "seg"]) p.delete(k);
  return p.toString();
}

export function DashboardEditor({ initial, startQuery, filters, members, channels = null, me, canManage, hideArr, onDone }: {
  initial: EditorDashboard | null;
  /** A new dashboard's filter, from the Insights page. */
  startQuery?: string | null;
  /** value = an Insights query without range; the first is "Whole workspace" (""). */
  filters: Opt[];
  members: Opt[];
  /** Slack channels the bot is in; null when Slack isn't connected or the viewer can't post. */
  channels?: Opt[] | null;
  me: string;
  canManage: boolean;
  hideArr: boolean;
  onDone?: () => void;
}) {
  const router = useRouter();
  const toast = useToast();
  const [busy, start] = useTransition();
  const q0 = new URLSearchParams(initial?.query ?? startQuery ?? "");
  const [name, setName] = useState(initial?.name ?? "");
  const [filter, setFilter] = useState(stripRange(initial?.query ?? startQuery ?? filters[0]?.value ?? ""));
  const [range, setRange] = useState(q0.get("t") ?? "3m");
  const [cards, setCards] = useState<string[]>(initial?.cards ?? [...DEFAULT_CARDS]);
  const [shared, setShared] = useState(initial?.shared ?? false);
  const s = initial?.schedule;
  const [freq, setFreq] = useState<string>(s?.freq ?? "off");
  const [weekday, setWeekday] = useState(String(s?.weekday ?? 1));
  const [hour, setHour] = useState(String(s?.hour ?? 9));
  const [recipients, setRecipients] = useState<string[]>(s?.recipients ?? [me]);
  const [slack, setSlack] = useState<string>(s?.slack?.id ?? "");
  const slackOpts: Opt[] = channels ? [{ value: "", label: "No channel" }, ...channels, ...(s?.slack && !channels.some(c => c.value === s.slack!.id) ? [{ value: s.slack.id, label: `#${s.slack.name}` }] : [])] : [];
  const slackPick = slack ? { id: slack, name: (slackOpts.find(o => o.value === slack)?.label ?? slack).replace(/^#/, "") } : null;

  const avail = CARDS.filter(c => !(hideArr && c.arr));
  const addable = avail.filter(c => !cards.includes(c.key)).map(c => ({ value: c.key, label: c.label }));
  const labelOf = (k: string) => CARDS.find(c => c.key === k)?.label ?? k;
  const filterOpts = filters.some(f => f.value === filter) ? filters : [...filters, { value: filter, label: describeQuery(filter) ?? "Current Reports filter" }];
  const move = (i: number, d: number) => setCards(cs => { const n = [...cs]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x!); return n; });

  function save() {
    const p = new URLSearchParams(filter);
    if (range !== "3m") p.set("t", range);
    start(async () => {
      const r = await saveDashboard({
        id: initial?.id, name, query: p.toString(), cards, shared,
        schedule: {
          freq: freq as DashboardSchedule["freq"], weekday: Number(weekday), hour: Number(hour),
          tz: Intl.DateTimeFormat().resolvedOptions().timeZone, recipients: canManage ? recipients : [me],
          slack: canManage ? slackPick : (s?.slack ?? null),
        },
      });
      if (!r.ok) { toast.show({ message: r.error, tone: "error" }); return; }
      toast.show({ message: initial ? "Dashboard saved" : "Dashboard created" });
      onDone?.();
      if (!initial) router.push(`/insights/dashboards/${r.id}`); else router.refresh();
    });
  }

  return (
    <div className="wf-form col gap-2">
      <div className="wf-grid">
        <label className="text-xs muted" htmlFor="db-name">Name</label>
        <input id="db-name" className="input" value={name} maxLength={80} onChange={e => setName(e.target.value)} placeholder="Weekly review" />
        <label className="text-xs muted">Requests</label>
        <Dropdown ariaLabel="Requests" value={filter} options={filterOpts} onChange={setFilter} />
        <label className="text-xs muted">Date range</label>
        <Dropdown ariaLabel="Date range" value={range} options={RANGE_OPTS} onChange={setRange} />
        <span className="eyebrow wf-span">Cards</span>
        <div className="wf-span col">
          {cards.map((k, i) => (
            <div key={k} className="row gap-2 wf-row" style={{ alignItems: "center" }}>
              <span className="grow text-sm">{labelOf(k)}</span>
              <Btn sm variant="ghost" aria-label="Move up" disabled={busy || i === 0} onClick={() => move(i, -1)}>↑</Btn>
              <Btn sm variant="ghost" aria-label="Move down" disabled={busy || i === cards.length - 1} onClick={() => move(i, 1)}>↓</Btn>
              <Btn sm variant="ghost" aria-label={`Remove ${labelOf(k)}`} disabled={busy} onClick={() => setCards(cs => cs.filter(x => x !== k))}>Remove</Btn>
            </div>
          ))}
          {addable.length > 0 && cards.length < CARD_LIMIT && (
            <div style={{ maxWidth: 320, marginTop: 8 }}>
              <Dropdown ariaLabel="Add a card" value={null} placeholder="Add a card" options={addable} onChange={v => setCards(cs => [...cs, v])} />
            </div>
          )}
        </div>
        <span className="eyebrow wf-span">Send</span>
        <label className="text-xs muted">Send</label>
        <Dropdown ariaLabel="Send" value={freq} options={FREQ} onChange={setFreq} />
        {freq === "weekly" && <><label className="text-xs muted">Day</label><Dropdown ariaLabel="Day" value={weekday} options={DAYS} onChange={setWeekday} /></>}
        {freq !== "off" && <><label className="text-xs muted">Time</label><Dropdown ariaLabel="Time" value={hour} options={HOURS} onChange={setHour} /></>}
        {freq !== "off" && canManage && (
          <><label className="text-xs muted">To</label>
            <MultiPick ariaLabel="Send to" none="Pick people" options={members} value={recipients} onChange={setRecipients} /></>
        )}
        {freq !== "off" && !canManage && <><label className="text-xs muted">To</label><span className="text-sm">You</span></>}
        {freq !== "off" && canManage && !channels && (
          <><label className="text-xs muted">Slack</label><Link href="/settings/integrations#slack" className="text-sm">Connect Slack to post to a channel</Link></>
        )}
        {freq !== "off" && canManage && channels && (
          <><label className="text-xs muted">Slack</label>
            <div className="col gap-1">
              <Dropdown ariaLabel="Slack channel" value={slack} options={slackOpts} onChange={setSlack} searchable={slackOpts.length > 8} />
              <span className="text-2xs muted">{channels.length ? "Posted without ARR." : "Invite @Crumb to a channel to post there."}</span>
            </div></>
        )}
        {canManage && <div className="wf-span row gap-2" style={{ alignItems: "center" }}><Switch on={shared} label="Share with the team" onClick={() => setShared(v => !v)} disabled={busy} /><span className="text-sm">Share with the team</span></div>}
      </div>
      <div className="row gap-2" style={{ justifyContent: "flex-end" }}>
        {onDone && <Btn sm onClick={onDone} disabled={busy}>Cancel</Btn>}
        <Btn sm variant="primary" disabled={busy || !name.trim() || !cards.length || (freq !== "off" && canManage && !recipients.length && !slack)} onClick={save}>{initial ? "Save" : "Create dashboard"}</Btn>
      </div>
    </div>
  );
}
