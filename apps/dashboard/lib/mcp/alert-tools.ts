import "server-only";
import { desc, eq } from "drizzle-orm";
import { db, signalAlertRules, signalAlerts, workspaceUsers, type SignalAlertConfig } from "@crumb/db";
import { deleteAlert, saveAlert, setAlertEnabled } from "@/app/(app)/automation/alerts/actions";
import type { Session } from "@/lib/auth";
import { slackChannelsFor } from "@/lib/dashboards-db";
import { may } from "@/lib/permissions";
import { signalOptions } from "@/lib/signals/query";
import { parseSignalScope } from "@/lib/signals/scope";
import { sourceLabel } from "@/lib/signals/types";
import { appTool, bad, findTeammate, ok, text } from "./app-session";
import { named } from "./views";

// Automation > Alerts: a warning when more feedback comes in than usual.

const ALERT = { type: "string", description: "The alert's name or id." };
const ON = { more_feedback: "volume", more_complaints: "negative" } as const;
const WINDOWS = [1, 6, 24];

const editor = ({ user }: Session) => { if (!may(user, "requests.edit")) bad("Your role can't change alerts."); };
const loadAlerts = (ws: string) => db.select().from(signalAlertRules).where(eq(signalAlertRules.workspaceId, ws)).orderBy(signalAlertRules.createdAt);
const options = (ws: string) => signalOptions(ws, parseSignalScope({ t: "1y", channel: "all" }));
const any = (v: unknown) => /^(any|none)$/i.test(String(v).trim());

export const ALERT_READ_TOOLS = [
  appTool({
    name: "list_alerts",
    description: "The alerts that warn when more feedback or complaints come in than the last 28 days predict, who gets each, and the last 50 that went out. Also the sources, platforms and Slack channels save_alert can use.",
    async run({ session, link }) {
      const w = session.workspace;
      const [rules, sent, can, people, channels] = await Promise.all([
        loadAlerts(w.id), db.select().from(signalAlerts).where(eq(signalAlerts.workspaceId, w.id)).orderBy(desc(signalAlerts.createdAt)).limit(50), options(w.id),
        db.select({ id: workspaceUsers.id, email: workspaceUsers.email }).from(workspaceUsers).where(eq(workspaceUsers.workspaceId, w.id)), may(session.user, "requests.edit") ? slackChannelsFor(w) : null,
      ]);
      const on = (m: string) => (m === "negative" ? "more_complaints" : "more_feedback");
      return {
        alerts: rules.map(({ id, name, enabled, config: c }) => {
          const s = parseSignalScope(Object.fromEntries(new URLSearchParams(c.query)));
          return {
            alert_id: id, name, on: enabled, alert_on: on(c.metric), topic: s.topic ? can.topics.find(t => t.id === s.topic)?.name ?? "a removed topic" : c.perTopic ? "each" : "all",
            source: s.kind, platform: s.platform, channel: s.channel, window_hours: c.windowHours, sensitivity: c.sensitivity,
            email: c.recipients.flatMap(r => people.find(p => p.id === r)?.email ?? []), slack_channel: c.slack?.name ?? null, webhooks: c.webhook, last_sent: sent.find(a => a.ruleId === id)?.createdAt ?? null,
          };
        }),
        sent: sent.map(a => ({ at: a.createdAt, alert: a.ruleName, alert_on: on(a.metric), topic: a.topicName, hours: Math.round((a.windowEnd.getTime() - a.windowStart.getTime()) / 3_600_000), feedback: a.observed, usual: Math.round(a.expected * 10) / 10, sent_to: a.delivered })),
        can_use: { sources: can.kinds, platforms: can.platforms, slack_channels: channels?.map(c => c.name) ?? null }, link: link("/automation/alerts"),
      };
    },
  }),
];

export const ALERT_WRITE_TOOLS = [
  appTool({
    name: "save_alert",
    writes: true,
    description: "Add an alert, or change or switch one by naming it in alert. Crumb checks every 5 minutes and warns by email, in Slack or through webhooks. A new alert goes to your own email unless you name who gets it.",
    input: {
      properties: {
        alert: ALERT, name: { type: "string" }, on: { type: "boolean" },
        alert_on: { type: "string", enum: Object.keys(ON) }, topic: { type: "string", description: "A topic's name or id, \"each\" for every topic on its own, or \"all\" for all feedback together. A new alert takes each when there are topics." },
        source: { type: "string", description: "Like appstore, or \"any\"." }, platform: { type: "string", description: "Like ios, or \"any\"." }, channel: { type: "string", enum: ["production", "beta", "all"], description: "Released apps (the default), beta builds or both." },
        window_hours: { type: "integer", description: "1 (the default), 6 or 24." }, sensitivity: { type: "string", enum: ["high", "normal", "low"], description: "high sends more alerts." },
        email: { type: "array", items: { type: "string" }, maxItems: 50, description: "Teammates' emails or \"me\". Replaces the list." }, slack_channel: { type: "string", description: "A channel @Crumb is in, or \"none\"." }, webhooks: { type: "boolean", description: "Send signal.spike to the workspace's webhooks." },
      },
    },
    async run({ session, args, link }) {
      editor(session);
      const w = session.workspace, was = args.alert === undefined ? null : named(await loadAlerts(w.id), args.alert, "alert"), c = was?.config;
      const given = (k: string) => args[k] !== undefined && args[k] !== null;
      const changes = Object.keys(args).filter(k => k !== "alert" && k !== "on" && given(k));
      let id = was?.id;
      if (!was || changes.length) {
        const name = text(args.name) ?? was?.name ?? bad("name is required");
        const can = await options(w.id), q = new URLSearchParams(c?.query ?? "");
        let perTopic = c?.perTopic ?? can.topics.length > 0;
        if (given("topic")) {
          const t = String(args.topic).trim().toLowerCase();
          q.delete("topic");
          perTopic = t === "each";
          // A sub-topic's label has its parent in front: its own name is enough.
          if (t !== "each" && t !== "all") q.set("topic", named(can.topics.some(x => x.name.toLowerCase() === t) ? can.topics : can.topics.map(x => ({ ...x, name: x.name.split(" › ").at(-1)! })), args.topic, "topic").id);
        }
        if (given("source")) {
          const v = String(args.source).trim().toLowerCase();
          if (any(v)) q.delete("kind");
          else q.set("kind", can.kinds.find(k => k.toLowerCase() === v || sourceLabel(k).toLowerCase() === v) ?? bad(`No feedback from "${String(args.source)}" yet. There is some from: ${can.kinds.join(", ") || "nowhere"}.`));
        }
        if (given("platform")) {
          const v = String(args.platform).trim().toLowerCase();
          if (any(v)) q.delete("platform");
          else q.set("platform", can.platforms.find(p => p.toLowerCase() === v) ?? bad(`No feedback from platform "${String(args.platform)}" yet. There is some from: ${can.platforms.join(", ") || "none"}.`));
        }
        if (given("channel")) q.set("channel", String(args.channel));
        const windowHours = given("window_hours") ? Number(args.window_hours) : c?.windowHours ?? 1;
        if (!WINDOWS.includes(windowHours)) bad(`window_hours must be one of: ${WINDOWS.join(", ")}`);
        let recipients = c?.recipients ?? (given("slack_channel") || args.webhooks === true ? [] : [session.user.id]);
        if (given("email")) {
          recipients = [];
          for (const e of args.email as string[]) recipients.push((await findTeammate(session, e)).id);
        }
        let slack = c?.slack ?? null;
        if (given("slack_channel")) {
          const v = String(args.slack_channel).trim().replace(/^#/, "").toLowerCase();
          const channels = v === "none" ? [] : await slackChannelsFor(w) ?? bad("Connect Slack to post to a channel.");
          slack = v === "none" ? null : channels.find(x => x.name.toLowerCase() === v) ?? bad(`Crumb isn't in #${v}. Invite @Crumb to that channel first.`);
        }
        const r = ok(await saveAlert({
          id, name, query: q.toString(), metric: given("alert_on") ? ON[args.alert_on as keyof typeof ON] : c?.metric ?? "volume", windowHours: windowHours as SignalAlertConfig["windowHours"],
          sensitivity: (args.sensitivity as SignalAlertConfig["sensitivity"] | undefined) ?? c?.sensitivity ?? "normal", perTopic, recipients, slack: slack && { id: slack.id, name: slack.name }, webhook: (args.webhooks as boolean | undefined) ?? c?.webhook ?? false,
        }));
        id = r.id;
      } else if (!given("on")) bad("Say what to change.");
      if (given("on") && args.on !== (was?.enabled ?? true)) ok(await setAlertEnabled(id!, args.on === true));
      return { ok: true, alert_id: id, on: (args.on as boolean | undefined) ?? was?.enabled ?? true, link: link("/automation/alerts") };
    },
  }),
  appTool({
    name: "delete_alert",
    writes: true,
    description: "Delete an alert. What it sent stays in the list. To stop it for a while, use save_alert with on: false.",
    input: { properties: { alert: ALERT }, required: ["alert"] },
    async run({ session, args }) {
      editor(session);
      const a = named(await loadAlerts(session.workspace.id), args.alert, "alert");
      ok(await deleteAlert(a.id));
      return { ok: true, deleted: a.name };
    },
  }),
];
