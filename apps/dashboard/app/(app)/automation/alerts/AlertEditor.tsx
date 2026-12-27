"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Btn, Dropdown, Switch } from "@crumb/ui";
import type { SignalAlertConfig } from "@crumb/db";
import { MultiPick } from "@/components/MultiPick";
import { useToast } from "@/components/toast";
import { saveAlert } from "./actions";

type Opt = { value: string; label: string };
export type EditorAlert = { id: string; name: string; config: SignalAlertConfig };

const EACH = "each", ALL = "all";
const METRICS: Opt[] = [{ value: "volume", label: "More feedback than usual" }, { value: "negative", label: "More complaints than usual" }];
const WINDOWS: Opt[] = [{ value: "1", label: "In the last hour" }, { value: "6", label: "In the last 6 hours" }, { value: "24", label: "In the last 24 hours" }];
const SENS: Opt[] = [{ value: "high", label: "High: more alerts" }, { value: "normal", label: "Normal" }, { value: "low", label: "Low: only big spikes" }];
const CHANNELS: Opt[] = [{ value: "production", label: "Released apps" }, { value: "beta", label: "Beta only" }, { value: "all", label: "Released and beta" }];

/** New alert or edit one. Every choice is a dropdown. */
export function AlertEditor({ initial, topics, kinds, platforms, members, channels, me, hasTopics, onDone }: {
  initial: EditorAlert | null;
  topics: Opt[]; kinds: Opt[]; platforms: Opt[]; members: Opt[];
  /** Slack channels the bot is in; null when Slack isn't connected. */
  channels: Opt[] | null;
  me: string;
  hasTopics: boolean;
  onDone: () => void;
}) {
  const router = useRouter();
  const toast = useToast();
  const [busy, start] = useTransition();
  const c = initial?.config;
  const q = new URLSearchParams(c?.query ?? "");
  const [name, setName] = useState(initial?.name ?? "");
  const [watch, setWatch] = useState(q.get("topic") ?? (c ? (c.perTopic ? EACH : ALL) : hasTopics ? EACH : ALL));
  const [kind, setKind] = useState(q.get("kind") ?? "");
  const [platform, setPlatform] = useState(q.get("platform") ?? "");
  const [channel, setChannel] = useState(q.get("channel") ?? "production");
  const [metric, setMetric] = useState<string>(c?.metric ?? "volume");
  const [win, setWin] = useState(String(c?.windowHours ?? 1));
  const [sens, setSens] = useState<string>(c?.sensitivity ?? "normal");
  const [recipients, setRecipients] = useState<string[]>(c?.recipients ?? [me]);
  const [slack, setSlack] = useState(c?.slack?.id ?? "");
  const [webhook, setWebhook] = useState(c?.webhook ?? false);
  const slackOpts: Opt[] = channels ? [{ value: "", label: "No channel" }, ...channels, ...(c?.slack && !channels.some(o => o.value === c.slack!.id) ? [{ value: c.slack.id, label: `#${c.slack.name}` }] : [])] : [];
  const watchOpts: Opt[] = [
    ...(hasTopics ? [{ value: EACH, label: "Each topic on its own" }] : []),
    { value: ALL, label: "All feedback together" },
    ...topics,
  ];

  const save = () => {
    const p = new URLSearchParams();
    if (watch !== EACH && watch !== ALL) p.set("topic", watch);
    if (kind) p.set("kind", kind);
    if (platform) p.set("platform", platform);
    if (channel !== "production") p.set("channel", channel);
    start(async () => {
      const r = await saveAlert({
        id: initial?.id, name, query: p.toString(), metric: metric as SignalAlertConfig["metric"],
        windowHours: Number(win) as SignalAlertConfig["windowHours"], sensitivity: sens as SignalAlertConfig["sensitivity"],
        perTopic: watch === EACH, recipients,
        slack: slack ? { id: slack, name: (slackOpts.find(o => o.value === slack)?.label ?? slack).replace(/^#/, "") } : null,
        webhook,
      });
      if (!r.ok) { toast.show({ message: r.error, tone: "error" }); return; }
      toast.show({ message: initial ? "Alert saved." : "Alert on. Crumb checks every 5 minutes." });
      onDone();
      router.refresh();
    });
  };

  return (
    <div className="wf-form col gap-2">
      <div className="wf-grid">
        <label className="text-xs muted" htmlFor="al-name">Name</label>
        <input id="al-name" className="input" value={name} maxLength={80} onChange={e => setName(e.target.value)} placeholder="Login problems" />
        <span className="eyebrow wf-span">Watch</span>
        <label className="text-xs muted">Feedback</label>
        <Dropdown ariaLabel="Feedback" value={watch} options={watchOpts} onChange={setWatch} searchable={watchOpts.length > 8} />
        <label className="text-xs muted">Source</label>
        <Dropdown ariaLabel="Source" value={kind} options={[{ value: "", label: "Any source" }, ...kinds]} onChange={setKind} />
        {platforms.length > 0 && <><label className="text-xs muted">Platform</label>
          <Dropdown ariaLabel="Platform" value={platform} options={[{ value: "", label: "Any platform" }, ...platforms]} onChange={setPlatform} /></>}
        <label className="text-xs muted">Channel</label>
        <Dropdown ariaLabel="Channel" value={channel} options={CHANNELS} onChange={setChannel} />
        <span className="eyebrow wf-span">When</span>
        <label className="text-xs muted">Alert on</label>
        <Dropdown ariaLabel="Alert on" value={metric} options={METRICS} onChange={setMetric} />
        <label className="text-xs muted">Window</label>
        <Dropdown ariaLabel="Window" value={win} options={WINDOWS} onChange={setWin} />
        <label className="text-xs muted">Sensitivity</label>
        <Dropdown ariaLabel="Sensitivity" value={sens} options={SENS} onChange={setSens} />
        <span className="eyebrow wf-span">Send</span>
        <label className="text-xs muted">Email</label>
        <MultiPick ariaLabel="Email" none="Nobody" options={members} value={recipients} onChange={setRecipients} />
        <label className="text-xs muted">Slack</label>
        {channels
          ? <div className="col gap-1"><Dropdown ariaLabel="Slack channel" value={slack} options={slackOpts} onChange={setSlack} searchable={slackOpts.length > 8} />
              {!channels.length && <span className="text-2xs muted">Invite @Crumb to a channel to post there.</span>}</div>
          : <Link href="/settings/integrations#slack" className="text-sm">Connect Slack to post to a channel</Link>}
        <label className="text-xs muted">Webhooks</label>
        <div className="row gap-2" style={{ alignItems: "center" }}>
          <Switch on={webhook} label="Send to webhooks" onClick={() => setWebhook(v => !v)} disabled={busy} />
          <span className="text-sm">Send <span className="mono">signal.spike</span> to <Link href="/settings/webhooks">your endpoints</Link></span>
        </div>
      </div>
      <div className="row gap-2" style={{ justifyContent: "flex-end" }}>
        <Btn sm onClick={onDone} disabled={busy}>Cancel</Btn>
        <Btn sm variant="primary" disabled={busy || !name.trim() || (!recipients.length && !slack && !webhook)} onClick={save}>{initial ? "Save" : "Turn on alert"}</Btn>
      </div>
    </div>
  );
}
