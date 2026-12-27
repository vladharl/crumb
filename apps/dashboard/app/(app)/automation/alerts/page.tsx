import { may } from "@/lib/permissions";
import Link from "next/link";
import { desc, eq } from "drizzle-orm";
import { Card, CardHead, PageHead } from "@crumb/ui";
import { db, signalAlertRules, signalAlerts, workspaceUsers, type SignalAlertConfig } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { slackChannelsFor } from "@/lib/dashboards-db";
import { signalOptions } from "@/lib/signals/query";
import { parseSignalScope, PLATFORM_LABEL, signalQuery } from "@/lib/signals/scope";
import { sourceLabel } from "@/lib/signals/types";
import { fmtExpected } from "@/lib/signals/spikes";
import { LocalDate } from "@/components/LocalDate";
import { Info } from "../../insights/charts";
import { AlertRules, NewAlert, type RuleRow } from "./AlertRules";
import s from "./alerts.module.css";
import sig from "../../signals/signals.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Alerts · Automation" };

const WIN = { 1: "hour", 6: "6 hours", 24: "24 hours" } as const;

function describe(c: SignalAlertConfig, topicName: (id: string) => string): string {
  const q = new URLSearchParams(c.query);
  const what = c.metric === "negative" ? "complaints" : "feedback";
  const where = q.get("topic") ? `about ${topicName(q.get("topic")!)}` : c.perTopic ? "about any one topic" : "overall";
  const filters = [
    q.get("kind") && sourceLabel(q.get("kind")!),
    q.get("platform") && (PLATFORM_LABEL[q.get("platform")!] ?? q.get("platform")),
    q.get("channel") === "beta" ? "beta only" : q.get("channel") === "all" ? "released and beta" : null,
  ].filter(Boolean);
  return `More ${what} than usual ${where} in the last ${WIN[c.windowHours]}${filters.length ? `, ${filters.join(", ")}` : ""}. ${c.sensitivity[0]!.toUpperCase()}${c.sensitivity.slice(1)} sensitivity.`;
}

export default async function Alerts() {
  const { workspace, user } = await getActiveSession();
  const canEdit = may(user, "requests.edit");
  const [rules, fired, options, members, channels] = await Promise.all([
    db.select().from(signalAlertRules).where(eq(signalAlertRules.workspaceId, workspace.id)).orderBy(signalAlertRules.createdAt),
    db.select().from(signalAlerts).where(eq(signalAlerts.workspaceId, workspace.id)).orderBy(desc(signalAlerts.createdAt)).limit(50),
    signalOptions(workspace.id, parseSignalScope({ t: "1y", channel: "all" })),
    db.select({ id: workspaceUsers.id, name: workspaceUsers.name, email: workspaceUsers.email }).from(workspaceUsers).where(eq(workspaceUsers.workspaceId, workspace.id)),
    canEdit ? slackChannelsFor(workspace) : Promise.resolve(null),
  ]);
  const slackOn = !!workspace.slackBotToken || (isDemo(workspace) && !!workspace.slackInstalledAt);
  const topicName = (id: string) => options.topics.find(t => t.id === id)?.name ?? "a removed topic";
  const who = new Map(members.map(m => [m.id, m.name || m.email]));
  const last = new Map<string, Date>();
  for (const f of fired) if (f.ruleId && !last.has(f.ruleId)) last.set(f.ruleId, f.createdAt);
  const rows: RuleRow[] = rules.map(r => ({
    id: r.id, name: r.name, config: r.config, enabled: r.enabled, describe: describe(r.config, topicName),
    sendTo: [
      r.config.recipients.length ? `Email ${r.config.recipients.map(id => who.get(id)).filter(Boolean).slice(0, 3).join(", ")}${r.config.recipients.length > 3 ? ` and ${r.config.recipients.length - 3} more` : ""}` : null,
      r.config.slack ? `#${r.config.slack.name}${slackOn ? "" : " (Slack isn't connected)"}` : null,
      r.config.webhook ? "webhooks" : null,
    ].filter(Boolean).join(", "),
    lastFired: last.has(r.id) ? new Date(last.get(r.id)!).toISOString() : null,
  }));
  const editor = {
    topics: options.topics.map(t => ({ value: t.id, label: t.name })),
    kinds: options.kinds.map(k => ({ value: k, label: sourceLabel(k) })),
    platforms: options.platforms.map(p => ({ value: p, label: PLATFORM_LABEL[p] ?? p })),
    members: members.map(m => ({ value: m.id, label: m.name || m.email })),
    channels: channels ? channels.map(c => ({ value: c.id, label: `#${c.name}` })) : null,
    me: user.id,
    hasTopics: options.topics.length > 0,
  };
  return (
    <div className={sig.page}>
      <PageHead title={<>Alerts <Info label="How alerts work">Crumb checks every 5 minutes. It warns you when more comes in than the last 28 days predict.</Info></>} />
      {canEdit && <div className={s.head}><NewAlert {...editor} /></div>}
      <Card>
        <CardHead title="Alerts" />
        {rows.length === 0
          ? <div className={s.note}>No alerts yet.{canEdit ? " Start with one on each topic: a new crash or outage shows up within minutes." : " An admin or PM can add one."}</div>
          : <AlertRules rules={rows} canEdit={canEdit} editor={editor} />}
      </Card>
      <Card>
        <CardHead title="Sent" />
        {fired.length === 0 ? <div className={s.note}>Nothing sent yet.</div> : (
          <div className={s.tableWrap}>
            <table className={s.table}>
              <thead><tr><th scope="col">When</th><th scope="col">Alert</th><th scope="col">What</th><th scope="col" className={s.num}>Count</th><th scope="col" className={s.num}>Usual</th><th scope="col">Sent</th></tr></thead>
              <tbody>
                {fired.map(f => {
                  const hours = Math.round((f.windowEnd.getTime() - f.windowStart.getTime()) / 3_600_000);
                  const scope = parseSignalScope({ t: "7d", channel: "all", ...(f.topicId ? { topic: f.topicId } : {}), ...(f.metric === "negative" ? { rating: "low" } : {}) });
                  return (
                    <tr key={f.id}>
                      <td><LocalDate at={f.createdAt} time="today" /></td>
                      <td>{f.ruleName}</td>
                      <td><Link href={`/signals${signalQuery(scope)}`} style={{ color: "inherit" }}>{f.metric === "negative" ? "Complaints" : "Feedback"}{f.topicName ? ` about ${f.topicName}` : ""}</Link> <span className="text-xs muted">in {hours === 1 ? "an hour" : `${hours} hours`}</span></td>
                      <td className={`${s.num} ${s.up}`}>{f.observed}</td>
                      <td className={s.num}>{fmtExpected(f.expected)}</td>
                      <td className="text-xs muted">{[f.delivered.emails ? `${f.delivered.emails} email${f.delivered.emails === 1 ? "" : "s"}` : null, f.delivered.slack ? "Slack" : null, f.delivered.webhook ? "webhooks" : null].filter(Boolean).join(", ") || "Not sent"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
