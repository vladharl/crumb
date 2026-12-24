"use server";

import { may } from "@/lib/permissions";
import { revalidatePath } from "next/cache";
import { and, eq, sql } from "drizzle-orm";
import { db, signalAlertRules, workspaceUsers, type SignalAlertConfig } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { slackChannelsFor } from "@/lib/dashboards-db";
import { parseSignalScope, signalQuery } from "@/lib/signals/scope";

export type Result = { ok: true; id: string } | { ok: false; error: string };
const UUID = /^[0-9a-f-]{36}$/i;
const LIMIT = 50;

async function editor() {
  const { workspace, user } = await getActiveSession();
  if ((!may(user, "requests.edit")) || isDemo(workspace)) throw new Error("forbidden");
  return { workspace, user };
}

export type AlertInput = { id?: string; name: string } & SignalAlertConfig;

export async function saveAlert(input: AlertInput): Promise<Result> {
  let s; try { s = await editor(); } catch { return { ok: false, error: "Your role can't change alerts." }; }
  const name = String(input.name ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!name) return { ok: false, error: "Name the alert." };
  // The query keeps only Signals filters, without a date range.
  const scope = parseSignalScope(Object.fromEntries(new URLSearchParams(String(input.query ?? ""))));
  const query = signalQuery({ ...scope, t: "30d", sort: "new", q: null }).replace(/^\?/, "");
  const members = new Set((await db.select({ id: workspaceUsers.id }).from(workspaceUsers).where(eq(workspaceUsers.workspaceId, s.workspace.id))).map(m => m.id));
  const recipients = [...new Set((input.recipients ?? []).filter(id => members.has(id)))].slice(0, 50);
  let slack: SignalAlertConfig["slack"] = null;
  if (input.slack?.id) {
    const [prev] = input.id && UUID.test(input.id)
      ? await db.select({ c: signalAlertRules.config }).from(signalAlertRules).where(and(eq(signalAlertRules.id, input.id), eq(signalAlertRules.workspaceId, s.workspace.id))).limit(1)
      : [];
    if (prev?.c.slack?.id === input.slack.id) slack = prev.c.slack;
    else {
      const channels = await slackChannelsFor(s.workspace);
      const known = channels?.find(c => c.id === input.slack!.id);
      if (!known) return { ok: false, error: channels ? "Invite @Crumb to that channel first." : "Connect Slack to post to a channel." };
      slack = { id: known.id, name: known.name };
    }
  }
  const webhook = !!input.webhook;
  if (!recipients.length && !slack && !webhook) return { ok: false, error: "Send it somewhere: email, Slack or webhooks." };
  const config: SignalAlertConfig = {
    query,
    metric: input.metric === "negative" ? "negative" : "volume",
    windowHours: input.windowHours === 6 || input.windowHours === 24 ? input.windowHours : 1,
    sensitivity: input.sensitivity === "high" || input.sensitivity === "low" ? input.sensitivity : "normal",
    perTopic: !!input.perTopic && !scope.topic,
    recipients, slack, webhook,
  };
  if (input.id) {
    if (!UUID.test(input.id)) return { ok: false, error: "That alert no longer exists." };
    const [row] = await db.update(signalAlertRules).set({ name, config, updatedAt: new Date() })
      .where(and(eq(signalAlertRules.id, input.id), eq(signalAlertRules.workspaceId, s.workspace.id))).returning({ id: signalAlertRules.id });
    if (!row) return { ok: false, error: "That alert no longer exists." };
    revalidatePath("/automation/alerts");
    return { ok: true, id: row.id };
  }
  const [{ n }] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM signal_alert_rules WHERE workspace_id = ${s.workspace.id}`) as unknown as [{ n: number }];
  if (n >= LIMIT) return { ok: false, error: `A workspace can have ${LIMIT} alerts.` };
  const [row] = await db.insert(signalAlertRules).values({ workspaceId: s.workspace.id, name, config, byWorkspaceUserId: s.user.id }).returning({ id: signalAlertRules.id });
  revalidatePath("/automation/alerts");
  return { ok: true, id: row!.id };
}

export async function setAlertEnabled(id: string, enabled: boolean): Promise<Result> {
  let s; try { s = await editor(); } catch { return { ok: false, error: "Your role can't change alerts." }; }
  if (!UUID.test(id)) return { ok: false, error: "That alert no longer exists." };
  await db.update(signalAlertRules).set({ enabled, updatedAt: new Date() }).where(and(eq(signalAlertRules.id, id), eq(signalAlertRules.workspaceId, s.workspace.id)));
  revalidatePath("/automation/alerts");
  return { ok: true, id };
}

export async function deleteAlert(id: string): Promise<Result> {
  let s; try { s = await editor(); } catch { return { ok: false, error: "Your role can't change alerts." }; }
  if (!UUID.test(id)) return { ok: false, error: "That alert no longer exists." };
  await db.delete(signalAlertRules).where(and(eq(signalAlertRules.id, id), eq(signalAlertRules.workspaceId, s.workspace.id)));
  revalidatePath("/automation/alerts");
  return { ok: true, id };
}
