"use server";

import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { db, dashboards, workspaceUsers, type DashboardSchedule } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { getPerms } from "@/lib/permissions-server";
import { can, may } from "@/lib/permissions";
import { isDemo } from "@/lib/demo";
import { cleanCards, cleanSchedule } from "@/lib/dashboards";
import { slackChannelsFor } from "@/lib/dashboards-db";

export type Result = { ok: true; id: string } | { ok: false; error: string };

const UUID = /^[0-9a-f-]{36}$/i;
const LIMIT = 50;

export type DashboardInput = {
  id?: string;
  name: string;
  query: string;
  cards: string[];
  shared: boolean;
  schedule: Partial<DashboardSchedule>;
};

/** Only the Insights filter keys survive; anything else is dropped. */
function cleanQuery(q: string): string {
  const allowed = new Set(["t", "from", "to", "account", "tier", "type", "source", "tag", "assignee", "initiative", "area", "line", "rank"]);
  const out = new URLSearchParams();
  for (const [k, v] of new URLSearchParams(String(q ?? "").replace(/^\?/, ""))) {
    if ((allowed.has(k) || k.startsWith("cf.")) && v.length <= 200) out.append(k, v);
  }
  return out.toString().slice(0, 2000);
}

async function dashboardSlack(workspaceId: string, id: string | undefined) {
  if (!id || !UUID.test(id)) return null;
  const [row] = await db.select({ schedule: dashboards.schedule }).from(dashboards)
    .where(and(eq(dashboards.id, id), eq(dashboards.workspaceId, workspaceId))).limit(1);
  return row?.schedule.slack ?? null;
}

export async function saveDashboard(input: DashboardInput): Promise<Result> {
  const { workspace, user } = await getActiveSession();
  if (isDemo(workspace)) return { ok: false, error: "The demo is read-only." };
  const perms = await getPerms();
  const hideArr = !can(perms, "arr.view");
  const canManage = may(user, "requests.edit");
  const name = String(input.name ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!name) return { ok: false, error: "Name the dashboard." };
  const cards = cleanCards(input.cards ?? [], hideArr);
  if (!cards.length) return { ok: false, error: "Pick at least one card." };

  const members = await db.select({ id: workspaceUsers.id }).from(workspaceUsers).where(eq(workspaceUsers.workspaceId, workspace.id));
  // Only admins and PMs email other people; everyone else can email themselves.
  const allowed = new Set(canManage ? members.map(m => m.id) : [user.id]);
  const schedule = cleanSchedule(input.schedule, allowed);
  // Only admins and PMs post to a channel, and only one the bot is in. A
  // channel saved before stays when the editor sends it back unchanged.
  if (schedule.slack) {
    const keep = (await dashboardSlack(workspace.id, input.id))?.id === schedule.slack.id;
    if (!keep && !canManage) {
      delete schedule.slack;
    } else if (!keep) {
      const channels = await slackChannelsFor(workspace);
      const known = channels?.find(c => c.id === schedule.slack!.id);
      if (!known) return { ok: false, error: channels ? "Invite @Crumb to that channel first." : "Connect Slack to post to a channel." };
      schedule.slack = { id: known.id, name: known.name };
    }
  }
  const finalSchedule = schedule.freq !== "off" && !schedule.recipients?.length && !schedule.slack ? { freq: "off" as const } : schedule;
  const shared = canManage && !!input.shared;

  let existing = null;
  if (input.id) {
    if (!UUID.test(input.id)) return { ok: false, error: "Dashboard not found." };
    [existing] = await db.select().from(dashboards).where(and(eq(dashboards.id, input.id), eq(dashboards.workspaceId, workspace.id))).limit(1);
    if (!existing) return { ok: false, error: "Dashboard not found." };
    if (existing.workspaceUserId !== user.id && !(existing.shared && may(user, "settings.manage"))) return { ok: false, error: "Only its owner or an admin can change this dashboard." };
  }

  const values = { name, query: cleanQuery(input.query), cards, shared, schedule: finalSchedule, updatedAt: new Date() };
  if (existing) {
    // A reader without ARR keeps the owner's ARR cards they can't see.
    const kept = hideArr ? existing.cards.filter(k => !cards.includes(k as never) && cleanCards([k], true).length === 0) : [];
    await db.update(dashboards).set({ ...values, cards: [...cards, ...kept] }).where(eq(dashboards.id, existing.id));
    revalidatePath("/insights/dashboards");
    return { ok: true, id: existing.id };
  }
  const count = (await db.select({ id: dashboards.id }).from(dashboards).where(eq(dashboards.workspaceId, workspace.id))).length;
  if (count >= LIMIT) return { ok: false, error: `A workspace can have ${LIMIT} dashboards.` };
  const [row] = await db.insert(dashboards).values({ ...values, workspaceId: workspace.id, workspaceUserId: user.id }).returning({ id: dashboards.id });
  revalidatePath("/insights/dashboards");
  return { ok: true, id: row!.id };
}

export async function deleteDashboard(id: string): Promise<{ ok: boolean; error?: string }> {
  const { workspace, user } = await getActiveSession();
  if (isDemo(workspace) || !UUID.test(id)) return { ok: false, error: "Dashboard not found." };
  const [d] = await db.select().from(dashboards).where(and(eq(dashboards.id, id), eq(dashboards.workspaceId, workspace.id))).limit(1);
  if (!d) return { ok: false, error: "Dashboard not found." };
  if (d.workspaceUserId !== user.id && !(d.shared && may(user, "settings.manage"))) return { ok: false, error: "Only its owner or an admin can delete it." };
  await db.delete(dashboards).where(eq(dashboards.id, id));
  revalidatePath("/insights/dashboards");
  return { ok: true };
}
