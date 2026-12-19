import "server-only";
import { eq, sql } from "drizzle-orm";
import { db, workspaces, workspaceUsers } from "@crumb/db";
import { sendVendorNudge } from "../email";
import type { DigestSection } from "../email/template";
import { insightSection, isSpike, type Week } from "./digest";
import { originFromHeaders } from "../origin";
import { SAMPLE_ACCOUNT_EXTERNAL_ID } from "../samples";
import { escapeSlackText } from "../slack/notify";
import { nudge } from "../vendor-notify";
import { log } from "../log";

const DAY = 86_400_000;

// Items that count: not merged away, not the sample account.
const realItems = (ws: string) => sql`i.workspace_id = ${ws} AND i.merged_into_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM accounts sa WHERE sa.id = i.account_id AND sa.external_crm_id = ${SAMPLE_ACCOUNT_EXTERNAL_ID})`;

async function loadWeek(ws: string, now: number): Promise<Week> {
  const cur = new Date(now - 7 * DAY);
  const prev = new Date(now - 14 * DAY);
  const rows = await db.execute(sql`
    SELECT
      (SELECT count(*)::int FROM items i WHERE ${realItems(ws)} AND i.created_at > ${cur}) AS cur,
      (SELECT count(*)::int FROM items i WHERE ${realItems(ws)} AND i.created_at > ${prev} AND i.created_at <= ${cur}) AS prev,
      (SELECT count(DISTINCT i.id)::int FROM items i JOIN status_events e ON e.item_id = i.id
        WHERE ${realItems(ws)} AND i.status IN ('shipped','declined') AND e.to_status = i.status AND e.at > ${cur}) AS closed,
      (SELECT count(*)::int FROM items i WHERE ${realItems(ws)} AND i.status = 'shipped'
        AND NOT EXISTS (SELECT 1 FROM customer_notifications n WHERE n.item_id = i.id AND n.kind = 'status'
          AND n.to_status = 'shipped')) AS untold
  `);
  const top = await db.execute(sql`
    SELECT i.short_id, i.title, count(DISTINCT g.account_id)::int AS n
    FROM items i JOIN items g ON (g.id = i.id OR g.merged_into_id = i.id)
    WHERE ${realItems(ws)} AND g.created_at > ${cur}
    GROUP BY i.id ORDER BY n DESC, i.created_at DESC LIMIT 1
  `);
  const r = (rows as unknown as Record<string, number>[])[0];
  const t = (top as unknown as Record<string, unknown>[])[0];
  return {
    cur: Number(r?.cur ?? 0), prev: Number(r?.prev ?? 0), closed: Number(r?.closed ?? 0), untold: Number(r?.untold ?? 0),
    topTitle: (t?.title as string) ?? null, topShortId: (t?.short_id as string) ?? null, topAccounts: Number(t?.n ?? 0),
  };
}

/** The Insights section for one workspace's weekly digests. Never throws. */
export async function weeklyInsightSection(workspaceId: string, now: number, origin: string | null): Promise<DigestSection | null> {
  try {
    return insightSection(await loadWeek(workspaceId, now), origin);
  } catch (err) {
    log.error("insight digest section failed", { scope: "crumb/insights", workspaceId, err });
    return null;
  }
}

// At most one alert a week per workspace (workspaces.insight_alert_at), to
// admins who keep "Insight alerts" on. Runs with the daily digest cron.
export async function sendInsightAlerts(now = Date.now()): Promise<{ checked: number; alerted: number }> {
  const since = new Date(now - 7 * DAY);
  const due = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(sql`${workspaces.insightAlertAt} IS NULL OR ${workspaces.insightAlertAt} < ${since}`);
  const origin = originFromHeaders(new Headers());
  let alerted = 0;
  for (const ws of due) {
    try {
      const res = await db.execute(sql`
        SELECT
          (SELECT count(*)::int FROM items i WHERE ${realItems(ws.id)} AND i.created_at > ${since}) AS cur,
          (SELECT count(*)::int FROM items i WHERE ${realItems(ws.id)} AND i.created_at > ${new Date(now - 35 * DAY)} AND i.created_at <= ${since}) AS prior
      `);
      const r = (res as unknown as Record<string, number>[])[0];
      const cur = Number(r?.cur ?? 0);
      const prior = Number(r?.prior ?? 0);
      if (!isSpike(cur, prior)) continue;
      const usual = Math.round(prior / 4);
      const headline = `${cur} new requests this week, against about ${usual} in a usual week.`;
      const url = origin ? `${origin}/insights?from=${since.toISOString().slice(0, 10)}` : null;
      await nudge({
        workspaceId: ws.id,
        pref: "insightAlertsRealtime",
        pools: [eq(workspaceUsers.role, "admin")],
        slack: { text: `*Feedback spike*\n${escapeSlackText(headline)}${url ? `\n<${url}|Open Insights →>` : ""}` },
        email: (to, workspaceName) => sendVendorNudge({
          to, workspaceName,
          subject: `Feedback spike: ${cur} new requests this week · ${workspaceName}`,
          headline, itemShortId: "Insights", itemTitle: "More feedback than usual this week",
          dashboardThreadUrl: url,
        }),
      });
      await db.update(workspaces).set({ insightAlertAt: new Date(now) }).where(eq(workspaces.id, ws.id));
      alerted++;
    } catch (err) {
      log.error("insight alert failed", { scope: "crumb/insights", workspaceId: ws.id, err });
    }
  }
  return { checked: due.length, alerted };
}
