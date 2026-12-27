"use client";

import { useEffect, useState } from "react";
import { useTransition } from "@/lib/use-save";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Btn, Card, CardHead, Dropdown, PageHead, Switch } from "@crumb/ui";
import { MultiPick } from "@/components/MultiPick";
import { useToast } from "@/components/toast";
import { useConfirm } from "@/components/confirm";
import { parseKeywords } from "@/lib/routing";
import { readLane } from "@/lib/flow/decide";
import { LANE_NAME } from "@/lib/flow/place";
import type { Caught } from "@/lib/flow/picture";
import { labelOf, ruleName, SOURCE_OPTIONS, TYPE_OPTIONS, type Opt } from "@/lib/flow/sentence";
import { offeredOptions } from "@/lib/integrations/feedback/offered";
import { deleteRule, saveRule, tryRule, type RuleInput } from "../../actions";
import s from "../../automation.module.css";

const NONE = "__none";
const ALSO: Opt[] = [
  { value: NONE, label: "nothing more" },
  { value: "fix", label: "let Crumb write a fix" },
  { value: "product", label: "mark it for the product team" },
  { value: "person", label: "mark it for a teammate" },
];

/** One rule as a sentence, with what it would have caught below it. */
export function RuleEditor({ initial, teams, people, areas, sourcesInUse, canFix }: {
  initial: (RuleInput & { id: string }) | null; teams: Opt[]; people: Opt[]; areas: Opt[]; sourcesInUse: string[]; canFix: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, start] = useTransition();
  const [types, setTypes] = useState<string[]>(initial?.match.types ?? []);
  const [sources, setSources] = useState<string[]>(initial?.match.sources ?? []);
  const [areaIds, setAreaIds] = useState<string[]>(initial?.match.areaIds ?? []);
  const [words, setWords] = useState((initial?.match.keywords ?? []).join(", "));
  const [team, setTeam] = useState<string | null>(initial?.queueId ?? null);
  const [person, setPerson] = useState<string | null>(initial?.assigneeId ?? null);
  const [outcome, setOutcome] = useState<string | null>(readLane(initial?.outcome));
  const [setType, setSetType] = useState<string | null>(initial?.setType ?? null);
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);

  const match = { types, sources, areaIds, keywords: parseKeywords(words) };
  const lane = readLane(outcome);
  const auto = ruleName(match, labelOf(teams, team) ?? (lane ? LANE_NAME[lane] : null) ?? labelOf(people, person));
  // Named by hand once it differs from what Crumb would call it.
  const [named, setNamed] = useState<string | null>(initial && initial.name !== auto ? initial.name : null);
  const name = named ?? auto;
  const does = !!(team || person || outcome || setType);

  // What it would have caught, a moment after the last change.
  const [caught, setCaught] = useState<Caught | null>(null);
  const key = JSON.stringify(match);
  useEffect(() => {
    let live = true;
    const t = setTimeout(async () => {
      const r = await tryRule(JSON.parse(key), initial?.id ?? null).catch(() => null);
      if (live && r?.ok) setCaught(r.caught);
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [key, initial?.id]);

  const leave = () => { router.push("/automation"); router.refresh(); };
  const save = () => start(async () => {
    const r = await saveRule({ id: initial?.id, name: name.trim() || auto, match, queueId: team, assigneeId: person, setType, outcome, enabled });
    toast.show(r.ok ? { message: "Rule saved" } : { message: r.error, tone: "error" });
    if (r.ok) leave();
  });
  const remove = async () => {
    if (!initial || !(await confirm({ title: `Delete ${initial.name}?`, confirmLabel: "Delete", destructive: true }))) return;
    start(async () => {
      const r = await deleteRule(initial.id);
      toast.show(r.ok ? { message: "Rule deleted" } : { message: r.error, tone: "error" });
      if (r.ok) leave();
    });
  };
  const orNone = (v: string) => (v === NONE ? null : v);

  return (
    <>
      <PageHead title={initial ? name : "New rule"} actions={<Switch on={enabled} label="Rule on" onClick={() => setEnabled(e => !e)} />} />
      <Card>
        <div className={s.say}>
          <span>When</span>
          <MultiPick ariaLabel="Type" none="anything" value={types} options={TYPE_OPTIONS} onChange={setTypes} />
          <span>comes from</span>
          <MultiPick ariaLabel="Source" none="anywhere" value={sources} options={offeredOptions(SOURCE_OPTIONS, [...sourcesInUse, ...sources])} onChange={setSources} />
          {areas.length > 0 && (
            <>
              <span>about</span>
              <MultiPick ariaLabel="Area" none="any area" value={areaIds} options={areas} onChange={setAreaIds} />
            </>
          )}
          <label htmlFor="rule-words">and mentions</label>
          <input id="rule-words" className="input" value={words} placeholder="anything" onChange={e => setWords(e.target.value)} />
          <span className={s.break} />
          <span>send it to</span>
          <Dropdown ariaLabel="Team" value={team ?? NONE} onChange={v => setTeam(orNone(v))} searchable={teams.length > 8}
            options={[{ value: NONE, label: teams.length ? "no team" : "no team yet" }, ...teams]} />
          <span>give it to</span>
          <Dropdown ariaLabel="Person" value={person ?? NONE} onChange={v => setPerson(orNone(v))} searchable={people.length > 8}
            options={[{ value: NONE, label: "nobody yet" }, ...people]} />
          <span>and</span>
          <Dropdown ariaLabel="Then" value={outcome ?? NONE} onChange={v => setOutcome(orNone(v))}
            options={ALSO.filter(o => canFix || o.value !== "fix" || outcome === "fix")} />
          <span className={s.break} />
          <span>Count it as</span>
          <Dropdown ariaLabel="Count it as" value={setType ?? NONE} onChange={v => setSetType(orNone(v))}
            options={[{ value: NONE, label: "what it already is" }, ...TYPE_OPTIONS]} />
          <label htmlFor="rule-name">and call this rule</label>
          <input id="rule-name" className="input" value={name} maxLength={80} onChange={e => setNamed(e.target.value)} />
        </div>
      </Card>
      {caught && caught.total > 0 && (
        <Card>
          <CardHead title={`Would have caught ${caught.n} of your last ${caught.total}`} />
          {caught.rows.map(r => (
            <div key={r.shortId} className={s.log}>
              <span className="mono text-xs muted">{r.shortId}</span>
              <Link href={`/thread/${r.shortId}`} style={{ color: "inherit" }}>{r.title}</Link>
              <span className="text-xs muted">{r.from}</span>
            </div>
          ))}
        </Card>
      )}
      <div className="row gap-2">
        {initial && <Btn variant="ghost" onClick={remove} disabled={busy}>Delete</Btn>}
        <span className="grow" />
        <Link href="/automation" className="btn" style={{ textDecoration: "none" }}>Cancel</Link>
        <Btn variant="primary" onClick={save} disabled={busy || !does}>Save</Btn>
      </div>
    </>
  );
}
