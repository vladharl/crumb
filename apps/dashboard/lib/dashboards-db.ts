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
import { parseScope, type Scope } from "./insights/scope";
import { loadKpis, loadTopRequests, type Ctx } from "./insights/data";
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
  const [k0, top0] = await Promise.all([loadKpis(ctx, targetHours), loadTopRequests(ctx, 5)]);
  const k = hideArr ? maskArrDeep(k0) : k0;
  const top = hideArr ? maskArrDeep(top0) : top0;
  const numbers: DigestSection = {
    heading: "Key numbers", total: 0, noCount: true, lines: [
      { shortId: "", title: `Median loop time: ${dur(k.loop.cur)}` },
      { shortId: "", title: `Median first reply: ${dur(k.resp.cur)}` },
      { shortId: "", title: `Open loops: ${k.open} (${k.awaiting} waiting on a first reply)` },
      { shortId: "", title: `New requests: ${k.vol.cur}${k.hasPrev ? ` (${k.vol.prev} before)` : ""}` },
      ...(hideArr ? [] : [{ shortId: "", title: `ARR waiting on an answer: ${formatArr(k.openArr, "", "$0")}` }]),
    ],
  };
  numbers.total = numbers.lines.length;
  const requests: DigestSection = {
    heading: "Top requests to build", total: top.rows.length,
    lines: top.rows.map(r => ({
      shortId: r.shortId, title: r.title,
      detail: [hideArr ? null : formatArr(r.arr, " ARR", ""), `${r.reach} ${r.reach === 1 ? "account" : "accounts"}`].filter(Boolean).join(" · "),
      url: origin ? `${origin}/thread/${r.shortId}` : null,
    })),
  };
  return requests.lines.length ? [numbers, requests] : [numbers];
}

/**
 * Hourly cron: email each dashboard whose schedule has come up, to its
 * recipients who are still active members. Each reader gets numbers at
 * their own access level. Moves last_sent_at once something went out.
 */
export async function sendDashboards(now = new Date()): Promise<{ checked: number; sent: number; emails: number }> {
  const all = await db.select({ d: dashboards, wsName: workspaces.name, target: workspaces.firstReplyTargetHours })
    .from(dashboards).innerJoin(workspaces, eq(workspaces.id, dashboards.workspaceId))
    .where(ne(sql`${dashboards.schedule} ->> 'freq'`, "off"));
  const origin = originFromHeaders(new Headers());
  let sent = 0, emails = 0;
  for (const { d, wsName, target } of all) {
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
      if (any) {
        await db.update(dashboards).set({ lastSentAt: now }).where(eq(dashboards.id, d.id));
        sent++;
      }
    } catch (err) {
      log.error("dashboard email failed", { scope: "crumb/dashboards", dashboardId: d.id, err });
    }
  }
  return { checked: all.length, sent, emails };
}
