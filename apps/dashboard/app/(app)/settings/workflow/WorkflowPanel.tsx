"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Btn, Card, CardHead, Dropdown, Ic, Pill, Switch } from "@crumb/ui";
import type { RoutingMatch } from "@crumb/db";
import { MultiPick } from "@/components/MultiPick";
import { useToast } from "@/components/toast";
import { useConfirm } from "@/components/confirm";
import { ITEM_TYPES, matchesEverything, parseKeywords } from "@/lib/routing";
import { CHECK_LABELS } from "@/lib/agent/config";
import { LANE_LABEL, LANES, readLane } from "@/lib/flow/decide";
import { AutoFixCard, TryRules, type AutoFixView } from "./AutoFixCard";
import { deleteQueue, deleteRule, reorderRules, saveQueue, saveRule, setAgent, setDecisionLog, type Result, type RuleInput } from "./actions";

type Opt = { value: string; label: string };
type QueueRow = { id: string; name: string; hours: number | null; ownerId: string | null };
type RuleRow = Required<Omit<RuleInput, "id">> & { id: string };

const TYPE_LABEL: Record<string, string> = { bug: "Bug", idea: "Idea", question: "Question", integration: "Integration" };
const TYPES: Opt[] = ITEM_TYPES.map(t => ({ value: t, label: TYPE_LABEL[t] }));
const SOURCES: Opt[] = [
  { value: "widget", label: "Widget" }, { value: "email", label: "Email" }, { value: "slack", label: "Slack" },
  { value: "portal", label: "Ideas portal" }, { value: "salesforce", label: "Salesforce" }, { value: "zendesk", label: "Zendesk" }, { value: "outlook", label: "Outlook" },
  { value: "intercom", label: "Intercom" }, { value: "freshdesk", label: "Freshdesk" }, { value: "gong", label: "Gong" },
  { value: "github", label: "GitHub" }, { value: "discord", label: "Discord" }, { value: "line", label: "Crumb Line" }, { value: "extension", label: "Browser extension" },
  { value: "mcp", label: "AI assistant (MCP)" }, { value: "import", label: "Import" },
];

const label = (opts: Opt[], v: string | null) => opts.find(o => o.value === v)?.label ?? null;

function summary(m: RoutingMatch, areas: Opt[]): string {
  if (matchesEverything(m)) return "Every new request";
  const parts: string[] = [];
  if (m.types?.length) parts.push(m.types.map(t => TYPE_LABEL[t] ?? t).join(" or "));
  if (m.areaIds?.length) parts.push(`in ${m.areaIds.map(a => label(areas, a) ?? "a removed area").join(" or ")}`);
  if (m.sources?.length) parts.push(`from ${m.sources.map(s => label(SOURCES, s) ?? s).join(" or ")}`);
  if (m.keywords?.length) parts.push(`mentions ${m.keywords.map(k => `"${k}"`).join(" or ")}`);
  return parts.join(", ");
}

type AgentView = { on: boolean; checks: string[]; lastRunAt: string | null };

export function WorkflowPanel({ canEdit, decisionLog, defaultHours, queues, rules, members, areas, agent, autoFix, canStop }: {
  canEdit: boolean;
  decisionLog: boolean;
  defaultHours: number;
  queues: QueueRow[];
  rules: RuleRow[];
  members: Opt[];
  areas: Opt[];
  agent: AgentView | null;
  autoFix: AutoFixView | null;
  canStop: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, start] = useTransition();
  const [editQueue, setEditQueue] = useState<QueueRow | "new" | null>(null);
  const [editRule, setEditRule] = useState<RuleRow | "new" | null>(null);
  const queueOpts: Opt[] = queues.map(q => ({ value: q.id, label: q.name }));

  function run(fn: () => Promise<Result>, ok: string, after?: () => void) {
    start(async () => {
      const r = await fn();
      if (!r.ok) { toast.show({ message: r.error, tone: "error" }); return; }
      toast.show({ message: ok });
      after?.();
      router.refresh();
    });
  }

  function move(i: number, d: -1 | 1) {
    const ids = rules.map(r => r.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    run(() => reorderRules(ids), "Order saved");
  }

  return (
    <>
      <Card>
        <CardHead title="Queues" after={canEdit && <Btn sm onClick={() => setEditQueue("new")} disabled={busy}>Add queue</Btn>} />
        <div className="card-body col gap-2">
          {editQueue === "new" && <QueueForm members={members} defaultHours={defaultHours} busy={busy}
            onCancel={() => setEditQueue(null)}
            onSave={q => run(() => saveQueue(q), "Queue added", () => setEditQueue(null))} />}
          {queues.length === 0 && editQueue !== "new" && (
            <p className="text-sm muted" style={{ margin: 0 }}>No queues yet. Add one, then route requests to it.</p>
          )}
          {queues.map(q => editQueue !== "new" && editQueue?.id === q.id ? (
            <QueueForm key={q.id} initial={q} members={members} defaultHours={defaultHours} busy={busy}
              onCancel={() => setEditQueue(null)}
              onSave={v => run(() => saveQueue({ ...v, id: q.id }), "Queue saved", () => setEditQueue(null))} />
          ) : (
            <div key={q.id} className="row gap-3 center wf-row">
              <span className="fw-med">{q.name}</span>
              <Pill>First reply in {q.hours ?? defaultHours}h</Pill>
              <span className="text-xs muted truncate">{q.ownerId ? `Owner: ${label(members, q.ownerId)}` : "No owner"}</span>
              {canEdit && (
                <span className="row gap-1" style={{ marginLeft: "auto" }}>
                  <Btn sm variant="ghost" onClick={() => setEditQueue(q)} disabled={busy}>Edit</Btn>
                  <Btn sm variant="ghost" disabled={busy} onClick={async () => {
                    if (await confirm({ title: `Delete ${q.name}?`, body: "Requests in it leave the queue and stop getting reminders.", confirmLabel: "Delete", destructive: true })) {
                      run(() => deleteQueue(q.id), "Queue deleted");
                    }
                  }}>Delete</Btn>
                </span>
              )}
            </div>
          ))}
        </div>
      </Card>

      <Card>
        <CardHead title="Routing rules" after={canEdit && <Btn sm onClick={() => setEditRule("new")} disabled={busy}>Add rule</Btn>} />
        <div className="card-body col gap-2">
          <p className="text-sm muted" style={{ margin: 0 }}>New requests take the first rule that matches.</p>
          {editRule === "new" && <RuleForm members={members} areas={areas} queues={queueOpts} busy={busy}
            onCancel={() => setEditRule(null)}
            onSave={r => run(() => saveRule(r), "Rule added", () => setEditRule(null))} />}
          {rules.map((r, i) => editRule !== "new" && editRule?.id === r.id ? (
            <RuleForm key={r.id} initial={r} members={members} areas={areas} queues={queueOpts} busy={busy}
              onCancel={() => setEditRule(null)}
              onSave={v => run(() => saveRule({ ...v, id: r.id }), "Rule saved", () => setEditRule(null))} />
          ) : (
            <div key={r.id} className="row gap-3 center wf-row" style={{ opacity: r.enabled ? 1 : 0.55 }}>
              <span className="mono text-xs muted">{i + 1}</span>
              <div className="col grow" style={{ minWidth: 0 }}>
                <span className="fw-med truncate">{r.name}</span>
                <span className="text-xs muted">
                  {summary(r.match, areas)} → {[
                    readLane(r.outcome) && LANE_LABEL[readLane(r.outcome)!],
                    r.queueId && label(queueOpts, r.queueId),
                    r.assigneeId && `assign ${label(members, r.assigneeId)}`,
                    r.setType && `mark ${TYPE_LABEL[r.setType]}`,
                  ].filter(Boolean).join(", ")}
                </span>
              </div>
              {canEdit && (
                <span className="row gap-1">
                  <Btn sm variant="ghost" aria-label="Move up" disabled={busy || i === 0} onClick={() => move(i, -1)}>↑</Btn>
                  <Btn sm variant="ghost" aria-label="Move down" disabled={busy || i === rules.length - 1} onClick={() => move(i, 1)}>↓</Btn>
                  <Btn sm variant="ghost" onClick={() => setEditRule(r)} disabled={busy}>Edit</Btn>
                  <Btn sm variant="ghost" disabled={busy} onClick={async () => {
                    if (await confirm({ title: `Delete ${r.name}?`, confirmLabel: "Delete", destructive: true })) run(() => deleteRule(r.id), "Rule deleted");
                  }}>Delete</Btn>
                </span>
              )}
            </div>
          ))}
          {rules.length > 0 && editRule === null && (canEdit || canStop) && <TryRules />}
        </div>
      </Card>

      {autoFix && <AutoFixCard key={autoFix.limits.never.join()} view={autoFix} canEdit={canEdit} canStop={canStop} />}

      <Card>
        <CardHead title="Decision log" />
        <div className="card-body row gap-3 center">
          <span className="text-sm grow">Ask for a reason and an owner on Planned, Set aside and Won’t ship</span>
          <Switch on={decisionLog} label="Decision log" disabled={!canEdit || busy}
            onClick={() => run(() => setDecisionLog(!decisionLog), decisionLog ? "Decision log off" : "Decision log on")} />
        </div>
      </Card>

      {agent && (
        <Card>
          <CardHead title="Background reviewer" />
          <div className="card-body col gap-3">
            <div className="row gap-3 center">
              <span className="text-sm grow">
                Crumb AI looks over new requests and chats every 10 minutes and asks you in Needs you. Nothing changes until you say yes.
                {agent.lastRunAt && <span className="text-mute"> Last look {new Date(agent.lastRunAt).toLocaleString()}.</span>}
              </span>
              <Switch on={agent.on} label="Background reviewer" disabled={!canEdit || busy}
                onClick={() => run(() => setAgent({ on: !agent.on, checks: agent.checks }), agent.on ? "Reviewer off" : "Reviewer on")} />
            </div>
            {agent.on && (Object.keys(CHECK_LABELS) as Array<keyof typeof CHECK_LABELS>).map((k) => {
              const on = agent.checks.includes(k);
              return (
                <div key={k} className="row gap-3 center">
                  <span className="text-sm grow">{CHECK_LABELS[k]}</span>
                  <Switch on={on} label={CHECK_LABELS[k]} disabled={!canEdit || busy}
                    onClick={() => run(() => setAgent({ on: true, checks: on ? agent.checks.filter((c) => c !== k) : [...agent.checks, k] }), on ? "Check off" : "Check on")} />
                </div>
              );
            })}
          </div>
        </Card>
      )}
    </>
  );
}

function QueueForm({ initial, members, defaultHours, busy, onCancel, onSave }: {
  initial?: QueueRow; members: Opt[]; defaultHours: number; busy: boolean;
  onCancel: () => void; onSave: (q: { name: string; hours: number | null; ownerId: string | null }) => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [hours, setHours] = useState(initial?.hours?.toString() ?? "");
  const [ownerId, setOwnerId] = useState<string | null>(initial?.ownerId ?? null);
  return (
    <div className="wf-form col gap-2">
      <div className="wf-grid">
        <label className="text-xs muted">Name</label>
        <input className="input" value={name} maxLength={60} placeholder="Support" onChange={e => setName(e.target.value)} autoFocus />
        <label className="text-xs muted">First reply within (hours)</label>
        <input className="input" inputMode="numeric" value={hours} placeholder={`${defaultHours} (workspace target)`} onChange={e => setHours(e.target.value.replace(/\D/g, ""))} />
        <label className="text-xs muted">Owner</label>
        <Dropdown ariaLabel="Owner" value={ownerId ?? "__none"} onChange={v => setOwnerId(v === "__none" ? null : v)}
          options={[{ value: "__none", label: "No owner" }, ...members]} searchable={members.length > 8} />
      </div>
      <div className="row gap-2">
        <Btn sm onClick={onCancel} disabled={busy}>Cancel</Btn>
        <Btn sm variant="primary" disabled={busy || !name.trim()} onClick={() => onSave({ name, hours: hours ? Number(hours) : null, ownerId })}>Save</Btn>
      </div>
    </div>
  );
}

function RuleForm({ initial, members, areas, queues, busy, onCancel, onSave }: {
  initial?: RuleRow; members: Opt[]; areas: Opt[]; queues: Opt[]; busy: boolean;
  onCancel: () => void; onSave: (r: RuleInput) => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [types, setTypes] = useState<string[]>(initial?.match.types ?? []);
  const [areaIds, setAreaIds] = useState<string[]>(initial?.match.areaIds ?? []);
  const [sources, setSources] = useState<string[]>(initial?.match.sources ?? []);
  const [keywords, setKeywords] = useState((initial?.match.keywords ?? []).join(", "));
  const [queueId, setQueueId] = useState<string | null>(initial?.queueId ?? null);
  const [assigneeId, setAssigneeId] = useState<string | null>(initial?.assigneeId ?? null);
  const [setType, setSetType] = useState<string | null>(initial?.setType ?? null);
  const [outcome, setOutcome] = useState<string | null>(initial?.outcome ?? null);
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  return (
    <div className="wf-form col gap-2">
      <div className="wf-grid">
        <label className="text-xs muted">Name</label>
        <input className="input" value={name} maxLength={80} placeholder="Defects to Support" onChange={e => setName(e.target.value)} autoFocus />
        <span className="eyebrow wf-span">When</span>
        <label className="text-xs muted">Type</label>
        <MultiPick ariaLabel="Type" none="Any type" value={types} options={TYPES} onChange={setTypes} />
        <label className="text-xs muted">Area</label>
        <MultiPick ariaLabel="Area" none={areas.length ? "Any area" : "No map yet"} value={areaIds} options={areas} onChange={setAreaIds} disabled={!areas.length} />
        <label className="text-xs muted">Source</label>
        <MultiPick ariaLabel="Source" none="Any source" value={sources} options={SOURCES} onChange={setSources} />
        <label className="text-xs muted">Mentions any of</label>
        <input className="input" value={keywords} placeholder="refund, printer, offline" onChange={e => setKeywords(e.target.value)} />
        <span className="eyebrow wf-span">Then</span>
        <label className="text-xs muted">Goes to</label>
        <Dropdown ariaLabel="Goes to" value={outcome ?? "__none"} onChange={v => setOutcome(v === "__none" ? null : v)}
          options={[{ value: "__none", label: "Not set" }, ...LANES.map(l => ({ value: l, label: LANE_LABEL[l] }))]} />
        <label className="text-xs muted">Queue</label>
        <Dropdown ariaLabel="Queue" value={queueId ?? "__none"} onChange={v => setQueueId(v === "__none" ? null : v)}
          options={[{ value: "__none", label: queues.length ? "No queue" : "Add a queue first" }, ...queues]} />
        <label className="text-xs muted">Assign to</label>
        <Dropdown ariaLabel="Assign to" value={assigneeId ?? "__none"} onChange={v => setAssigneeId(v === "__none" ? null : v)}
          options={[{ value: "__none", label: "Nobody" }, ...members]} searchable={members.length > 8} />
        <label className="text-xs muted">Mark as</label>
        <Dropdown ariaLabel="Mark as" value={setType ?? "__none"} onChange={v => setSetType(v === "__none" ? null : v)}
          options={[{ value: "__none", label: "Keep its type" }, ...TYPES]} />
        <label className="text-xs muted">On</label>
        <Switch on={enabled} label="Rule on" onClick={() => setEnabled(e => !e)} />
      </div>
      <div className="row gap-2">
        <Btn sm onClick={onCancel} disabled={busy}>Cancel</Btn>
        <Btn sm variant="primary" disabled={busy || !name.trim()} onClick={() => onSave({
          name, enabled, queueId, assigneeId, setType, outcome,
          match: { types, areaIds, sources, keywords: parseKeywords(keywords) },
        })}>Save</Btn>
      </div>
    </div>
  );
}
