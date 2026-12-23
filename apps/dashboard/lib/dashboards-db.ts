import "server-only";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { db, dashboards, workspaces, workspaceUsers, type Dashboard } from "@crumb/db";
import { sendDigest } from "./email";
import type { DigestSection } from "./email/template";
import { originFromHeaders } from "./origin";
import { permsFor } from "./permissions-db";
import { can } from "./permissions";
import { maskArrDeep } from "./arr-mask";
import { formatArr } from "./priority";
import { parseScope, requestsHref, type Scope } from "./insights/scope";
import { loadKpis, loadMoverCounts, loadNeeds, type Ctx } from "./insights/data";
import { changeText, rankMovers } from "./insights/trends";
import { botChannels, dashboardBlocks, postToChannel } from "./slack/channels";
import { openNullable } from "./crypto-at-rest";
import { integrationsAllowed } from "./entitlements";
import { isDue, scheduleText } from "./dashboards";
import { log } from "./log";

/** The Insights scope a dashboard's query stands for, narrowed for a viewer without ARR. */
export function dashboardScope(query: string, hideArr: boolean, now = new Date()): Scope {
  const scope = parseScope(Object.fromEntries(new URLSearchParams(query)), now);
  scope.section = "overview";
  if (hideArr) {
    scope.tier = null;
    if (scope.cmp?.startsWith("tier:")) scope.cmp = null;
    scope.rank = "accounts";
  }
  return scope;
}

/** Dashboards one member can open: their own and the shared ones. */
export async function listDashboards(workspaceId: string, me: string): Promise<Dashboard[]> {
  return db.select().from(dashboards)
    .where(and(eq(dashboards.workspaceId, workspaceId), sql`(${dashboards.workspaceUserId} = ${me} or ${dashboards.shared})`))
    .orderBy(dashboards.name);
}

export async function getDashboard(workspaceId: string, me: string, id: string): Promise<Dashboard | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [d] = await db.select().from(dashboards)
    .where(and(eq(dashboards.id, id), eq(dashboards.workspaceId, workspaceId), sql`(${dashboards.workspaceUserId} = ${me} or ${dashboards.shared})`))
    .limit(1);
  return d ?? null;
}

function dur(seconds: number): string {
  if (!(seconds > 0)) return "none yet";
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

/** The email body for one reader: key numbers and the top requests, masked when they can't see ARR. */
export async function dashboardSections(workspaceId: string, d: Dashboard, hideArr: boolean, targetHours: number, origin: string | null, now: Date): Promise<DigestSection[]> {
  const ctx: Ctx = { ws: workspaceId, s: dashboardScope(d.query, hideArr, now), me: d.workspaceUserId, now, hideArr };
  const [k0, top0, moves] = await Promise.all([loadKpis(ctx, targetHours), loadNeeds(ctx), loadMoverCounts(ctx)]);
  const k = hideArr ? maskArrDeep(k0) : k0;
  const top = hideArr ? maskArrDeep(top0) : top0;
  const numbers: DigestSection = {
    heading: "Key numbers", total: 0, noCount: true, lines: [
      { shortId: "", title: `Median time to outcome: ${dur(k.loop.cur)}` },
      { shortId: "", title: `Median first reply: ${dur(k.resp.cur)}` },
      { shortId: "", title: `Open requests: ${k.open} (${k.awaiting} waiting on a first reply)` },
      { shortId: "", title: `New requests: ${k.vol.cur}${k.hasPrev ? ` (${k.vol.prev} before)` : ""}` },
      ...(hideArr ? [] : [{ shortId: "", title: `ARR waiting on an answer: ${formatArr(k.openArr, "", "$0")}` }]),
    ],
  };
  numbers.total = numbers.lines.length;
  // The same two lists as the "What should we build?" card.
  const needs = (heading: string, list: typeof top.build): DigestSection => ({
    heading, total: list.length,
    lines: list.slice(0, 5).map(r => ({
      shortId: r.shortId ?? "", title: r.n > 1 ? `${r.title}: ${r.asks.join(", ")}` : r.title,
      detail: [hideArr ? null : formatArr(r.arr, " ARR", ""), `${r.reach} ${r.reach === 1 ? "customer" : "customers"}`].filter(Boolean).join(" · "),
      url: origin ? (r.shortId ? `${origin}/thread/${r.shortId}` : `${origin}${requestsHref(ctx.s, "build", { own: "1" }, { area: r.area!.id })}`) : null,
    })),
  });
  const build = needs("What to build", top.build);
  const fix = needs("Bugs to fix", top.fix);
  // Only changes the test calls clear, so a reader isn't sent chasing noise.
  const clear = rankMovers(moves.rows, 8).filter(m => m.significant).slice(0, 3);
  const changed: DigestSection = {
    heading: "Biggest changes", total: clear.length, noCount: true,
    lines: clear.map(m => ({ shortId: "", title: `${m.name}: ${m.prev} → ${m.cur} requests (${changeText(m.cur, m.prev)})` })),
  };
  return [numbers, ...(build.lines.length ? [build] : []), ...(fix.lines.length ? [fix] : []), ...(changed.lines.length ? [changed] : [])];
}

/**
 * Hourly cron: email each dashboard whose schedule has come up, to its
 * recipients who are still active members. Each reader gets numbers at
 * their own access level. Moves last_sent_at once something went out.
 */
export async function sendDashboards(now = new Date()): Promise<{ checked: number; sent: number; emails: number; posts: number }> {
  const all = await db.select({ d: dashboards, wsName: workspaces.name, target: workspaces.firstReplyTargetHours, ws: workspaces })
    .from(dashboards).innerJoin(workspaces, eq(workspaces.id, dashboards.workspaceId))
    .where(ne(sql`${dashboards.schedule} ->> 'freq'`, "off"));
  const origin = originFromHeaders(new Headers());
  let sent = 0, emails = 0, posts = 0;
  for (const { d, wsName, target, ws } of all) {
    if (!isDue(d.schedule, d.lastSentAt, now)) continue;
    try {
      const ids = d.schedule.recipients ?? [];
      const people = ids.length ? await db.select().from(workspaceUsers)
        .where(and(eq(workspaceUsers.workspaceId, d.workspaceId), isNull(workspaceUsers.deactivatedAt), sql`${workspaceUsers.id} = any(${sql.raw(`array[${ids.map(i => `'${i.replace(/[^0-9a-f-]/gi, "")}'`).join(",")}]::uuid[]`)})`)) : [];
      let any = false;
      for (const p of people) {
        const hideArr = !can(await permsFor(p), "arr.view");
        const ok = await sendDigest({
          to: p.email,
          subject: `${d.name}: ${d.schedule.freq === "weekly" ? "this week" : "today"} in Crumb`,
          workspaceName: wsName,
          eyebrow: "Dashboard",
          heading: d.name,
          sections: await dashboardSections(d.workspaceId, d, hideArr, target ?? 24, origin, now),
          cta: origin ? { label: "Open the dashboard", url: `${origin}/insights/dashboards/${d.id}` } : null,
          footer: `You get this because you're on the schedule of "${d.name}" (${scheduleText(d.schedule)}). Its owner can change that on the dashboard.`,
        });
        if (ok) { any = true; emails++; }
      }
      if (d.schedule.slack) {
        const ok = await postDashboardToSlack(ws, d, target ?? 24, origin, now);
        if (ok) { any = true; posts++; }
      }
      if (any) {
        await db.update(dashboards).set({ lastSentAt: now }).where(eq(dashboards.id, d.id));
        sent++;
      }
    } catch (err) {
      log.error("dashboard email failed", { scope: "crumb/dashboards", dashboardId: d.id, err });
    }
  }
  return { checked: all.length, sent, emails, posts };
}

/**
 * Post one dashboard to its Slack channel. Always without ARR: anyone in the
 * channel can read it, whatever their role in Crumb.
 */
export async function postDashboardToSlack(
  ws: Parameters<typeof integrationsAllowed>[0] & { slackBotToken: string | null },
  d: Dashboard, targetHours: number, origin: string | null, now: Date,
): Promise<boolean> {
  const channel = d.schedule.slack;
  if (!channel) return false;
  let token: string | null = null;
  try { token = integrationsAllowed(ws) ? openNullable(ws.slackBotToken) : null; } catch { token = null; }
  if (!token) {
    log.warn("dashboard slack post skipped: no Slack", { scope: "crumb/dashboards", dashboardId: d.id });
    return false;
  }
  const sections = await dashboardSections(d.workspaceId, d, true, targetHours, origin, now);
  const msg = dashboardBlocks({
    title: d.name,
    when: d.schedule.freq === "weekly" ? "This week in Crumb" : "Today in Crumb",
    sections,
    url: origin ? `${origin}/insights/dashboards/${d.id}` : null,
  });
  const r = await postToChannel(token, channel.id, msg);
  if (!r.ok) log.warn("dashboard slack post failed", { scope: "crumb/dashboards", dashboardId: d.id, error: r.error });
  return r.ok;
}

/** The channels the workspace's Crumb bot is in, for the schedule picker. Null when Slack isn't connected. */
export async function slackChannelsFor(ws: Parameters<typeof integrationsAllowed>[0] & { slackBotToken: string | null }) {
  let token: string | null = null;
  try { token = integrationsAllowed(ws) ? openNullable(ws.slackBotToken) : null; } catch { token = null; }
  if (!token) return null;
  const r = await botChannels(token);
  return r.ok ? r.channels : [];
}
