"use client";

import { useState } from "react";
import { Avatar, Btn, Dropdown, Pill } from "@crumb/ui";
import { useConfirm } from "@/components/confirm";
import { PERMISSIONS, permWord } from "@/lib/permissions";
import { periodLabel, type MemberView, type TeamView } from "@/lib/team/types";
import { decideAccess, finishReview, keepAll } from "./actions";
import { active, day, daysSince, extraFor, has, people, Problem, roleOf, seen, source, useRun } from "./parts";
import type { OpenDialog } from "./TeamView";
import s from "./team.module.css";

const lower = (t: string) => t[0]!.toLowerCase() + t.slice(1);
const SHOW: Array<[string, string]> = [["all", "Everyone"], ["todo", "Needs an answer"], ["sensitive", "Has sensitive data"], ["admin", "Has admin access"], ["old", "Not signed in for 90 days"], ["outside", "Outside your company"]];

/** What someone has in one group, in words. */
function inGroup(view: TeamView, m: MemberView, g: number): string {
  const all = PERMISSIONS.filter((p) => p.group === g);
  const on = all.filter((p) => has(view, m, p.key));
  if (on.length === all.length) return "all";
  if (g === 2 && on.length === all.length - 1 && !has(view, m, "billing.manage")) return "all but billing";
  return on.map((p) => { const x = extraFor(m, p.key); return p.label + (x ? ` (added${x.until ? `, until ${day(x.until)}` : ""})` : ""); }).join(", ") || "none";
}

export function ReviewTab({ view, now, open, onPerson }: { view: TeamView; now: string; open: OpenDialog; onPerson: (id: string) => void }) {
  const confirm = useConfirm();
  const { run, busy, error } = useRun();
  const [show, setShow] = useState("all");
  const [noting, setNoting] = useState<string | null>(null);
  const team = active(view);
  const old = (m: MemberView) => !!m.seen && daysSince(m.seen, now) >= 90;
  const touchy = (m: MemberView) => PERMISSIONS.some((p) => p.group > 0 && has(view, m, p.key));
  const deciders = team.filter((m) => m.id !== view.me && has(view, m, "team.manage")).map((m) => m.name);
  const left = team.filter((m) => !view.decisions[m.id]);
  const others = deciders.length > 0;
  const mineLeft = others && left.some((m) => m.id === view.me);
  const forMe = left.length - (mineLeft ? 1 : 0);
  const passes = (m: MemberView) =>
    show === "all" || (show === "todo" && !view.decisions[m.id]) || (show === "old" && old(m)) || (show === "outside" && m.outside)
    || (show === "sensitive" && PERMISSIONS.some((p) => p.group === 1 && has(view, m, p.key))) || (show === "admin" && PERMISSIONS.some((p) => p.group === 2 && has(view, m, p.key)));
  const last = view.reviews[0];
  const groups = last ? [true, false] : [null];
  const [year, quarter] = view.period.split("-Q").map(Number) as [number, number];
  const due = day(new Date(Date.UTC(year, quarter * 3, 0)).toISOString());

  async function finish() {
    const gone = team.filter((m) => view.decisions[m.id]?.d === "remove");
    if (gone.length && !(await confirm({
      title: `Finish and remove ${people(gone.length)}?`,
      body: `${gone.map((m) => m.name).join(", ")} will lose access now. Their open requests go to nobody, and their API keys stop working.`,
      confirmLabel: "Finish", destructive: true,
    }))) return;
    run(() => finishReview(), "Access review saved");
  }

  const past = view.reviews.length > 0 && (
    <div className={`card ${s.card}`}>
      <div className={s.head}><b className={s.grow}>Finished reviews</b></div>
      {view.reviews.map((r) => (
        <div key={r.id} className={s.line}><span className={s.grow}><b>{periodLabel(r.period)}</b> <span className="muted">{r.finishedBy}, {day(r.finishedAt)}</span></span><Btn sm onClick={() => open({ d: "record", r })}>Open</Btn></div>
      ))}
    </div>
  );
  if (view.finished) return <>{past}</>;

  return (
    <>
      <div className={`card ${s.card}`}>
        <div className={s.head}>
          <span className={s.grow}><b>{periodLabel(view.period)}</b> <span className="text-sm muted">due {due}</span></span>
          <Dropdown ariaLabel="Show" value={show} options={SHOW.map(([value, label]) => ({ value, label }))} onChange={setShow} />
          {!view.readOnly && <>
            <span className="text-sm muted">{left.length ? [forMe && `${forMe} left for you`, mineLeft && `1 for ${deciders.length > 1 ? "someone else" : deciders[0]}`].filter(Boolean).join(", ") : "Everyone has an answer"}</span>
            <Btn variant="primary" disabled={busy || left.length > 0} onClick={finish}>Finish and save</Btn>
          </>}
        </div>
        <Problem>{error}</Problem>
        {groups.map((g) => {
          const list = team.filter((m) => passes(m) && (g === null || m.changed === g));
          const easy = g === true ? [] : list.filter((m) => m.id !== view.me && !view.decisions[m.id] && !touchy(m) && !old(m) && !m.outside);
          if (!list.length) return null;
          return (
            <section key={String(g)}>
              {(g !== null || easy.length > 1) && <h3 className={s.group}>
                <span className={s.grow}>{g === null ? people(list.length) : `${g ? "Changed" : "Not changed"} since ${periodLabel(last!.period)} · ${list.length}`}</span>
                {!view.readOnly && easy.length > 1 && <Btn sm disabled={busy} onClick={() => run(() => keepAll(easy.map((m) => m.id)))}>Keep the {easy.length} with no sensitive or admin access</Btn>}
              </h3>}
              {list.map((m) => {
                const d = view.decisions[m.id];
                const self = m.id === view.me;
                const ownerOnly = m.roleKey === "owner" && !view.iAmOwner;
                const edits = PERMISSIONS.filter((p) => "level" in p && permWord(p.key, has(view, m, p.key)) === "Edit").map((p) => p.label.toLowerCase());
                return (
                  <div key={m.id} className={s.line}>
                    <Avatar>{m.initials}</Avatar>
                    <span className={s.grow}>
                      <button type="button" className={s.name} onClick={() => onPerson(m.id)}>{m.name}</button> <span className="muted">{roleOf(view, m).name}{source(m) ? `, ${lower(source(m))}` : ""}</span>{" "}
                      {m.outside && <Pill>Outside your company</Pill>} {m.endsAt && <Pill variant="amber">Ends {day(m.endsAt)}</Pill>} {old(m) ? <Pill variant="rust">{seen(m, now)}</Pill> : <span className="text-xs muted">{seen(m, now)}</span>}
                      <span className={`text-xs muted ${s.facts}`}>
                        Sensitive: {inGroup(view, m, 1)}. Admin: {inGroup(view, m, 2)}. Edits: {edits.join(", ") || "none"}.
                        {(m.keys.length > 0 || m.apps.length > 0) && ` Keys and apps: ${[...m.keys, ...m.apps].join(", ")}.`}
                      </span>
                      {d?.note && noting !== m.id && <span className={`text-xs ${s.facts}`}>“{d.note}”</span>}
                      {d && noting === m.id && <form className={s.note} onSubmit={(e) => { e.preventDefault(); const t = String(new FormData(e.currentTarget).get("note") ?? ""); run(() => decideAccess(m.id, d.d, t), null, () => setNoting(null)); }}>
                        <input className="input" name="note" autoFocus maxLength={300} defaultValue={d.note} aria-label={`Note about ${m.name}`} placeholder={d.d === "keep" ? "Why you keep it" : "Why you remove it"} />
                        <Btn sm disabled={busy}>Save</Btn>
                      </form>}
                    </span>
                    {view.readOnly ? null : d ? (
                      <span className={s.acts}>
                        <Pill variant={d.d === "keep" ? "green" : d.d === "remove" ? "rust" : "amber"}>{d.d === "keep" ? "Kept" : d.d === "remove" ? "Will be removed" : `Changed from ${d.from}`}</Pill>
                        {!(self && others) && <>
                          {d.d !== "change" && noting !== m.id && <button type="button" className={s.link} onClick={() => setNoting(m.id)}>Note</button>}
                          <button type="button" className={s.link} disabled={busy} onClick={() => run(() => decideAccess(m.id, null))}>{d.d === "change" ? "Decide again" : "Undo"}</button>
                        </>}
                      </span>
                    ) : self && others ? <span className="text-xs muted">{deciders.length > 1 ? "Someone else decides about you" : `${deciders[0]} decides about you`}</span> : (
                      <span className={s.acts}>
                        <Btn sm disabled={busy} onClick={() => run(() => decideAccess(m.id, "keep"))}>Keep</Btn>
                        {!self && !ownerOnly && <>
                          <Btn sm disabled={busy} onClick={() => open({ d: "role", m, review: true })}>Change role</Btn>
                          <Btn sm disabled={busy} onClick={() => run(() => decideAccess(m.id, "remove"))}>Remove</Btn>
                        </>}
                      </span>
                    )}
                  </div>
                );
              })}
            </section>
          );
        })}
        {!team.some(passes) && <div className={s.line}><span className="muted">Nobody</span></div>}
      </div>
      {past}
    </>
  );
}
