import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@crumb/db";
import { sendLifecycle } from "./email";
import { checkinsEnabled } from "./checkin";
import { originFromHeaders } from "./origin";
import { isCloud } from "./tier";
import { log } from "./log";

// State-based notes to a new workspace's first admin, sent by the same hourly
// sweep as the 24-hour check-in (POST /api/v1/internal/checkins) and behind the
// same switch (CRUMB_CHECKIN_EMAILS=1 plus CRUMB_OPS_EMAIL as Reply-To).
// Each step goes at most once per workspace (workspaces.lifecycle_sent), and
// at most one step per workspace per run. Cloud only.
//
//   install       2 to 7 days old, no widget, and no feedback source connected.
//   trial_ending  the Team trial ends within 3 days and nobody subscribed.
//   trial_ended   the trial ended in the last 3 days and nobody subscribed.

export type LifecycleStep = "install" | "trial_ending" | "trial_ended";

type Due = {
  workspace_id: string; workspace: string; slug: string; name: string; email: string;
  trial_ends_at: string | null; step: LifecycleStep;
};

const day = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" }) : "soon";

// The copy for each step. Plain and short, in Vlad's voice like the check-in.
export function lifecycleCopy(step: LifecycleStep, d: { workspace: string; trialEndsAt: string | null }, origin: string) {
  switch (step) {
    case "install":
      return {
        subject: `No feedback in ${d.workspace} yet`,
        paragraphs: [
          `Nothing sends customer requests to ${d.workspace} yet, so there is nothing to show you.`,
          "Tell Crumb where customers write to you today, such as Intercom, Slack or a spreadsheet. It takes you through one step at a time, and you can skip any of them.",
        ],
        button: { label: "Pick up where you left off", url: `${origin}/start?path=tools` },
      };
    case "trial_ending":
      return {
        subject: `Your Crumb Team trial ends ${day(d.trialEndsAt)}`,
        paragraphs: [
          `${d.workspace} has Team features on until ${day(d.trialEndsAt)}: more AI, Fix with AI, Linear, Jira and GitHub, and CRM sync for ARR.`,
          "To keep them, pick a plan. Team is $29 a month on the annual plan for your whole team. If you do nothing, the workspace moves to Free and keeps all its data.",
        ],
        button: { label: "Choose a plan", url: `${origin}/settings/billing?plan=team` },
      };
    case "trial_ended":
      return {
        subject: `${d.workspace} is on Crumb Free now`,
        paragraphs: [
          "Your Team trial ended, so Linear, Jira, GitHub and CRM sync are off. You still have Slack and 50 AI actions a month. Your feedback, replies and roadmap are all still there, and the widget keeps working.",
          "If you're an early-stage startup or an open-source project, you may qualify for Team free for a year. Otherwise, you can turn Team back on any time.",
        ],
        button: { label: "See plans", url: `${origin}/settings/billing` },
      };
  }
}

export async function sendLifecycleNotes(opts: { dryRun: boolean; now?: Date }) {
  if (!isCloud()) return { enabled: false, dryRun: true, due: [], sent: 0 };
  const now = (opts.now ?? new Date()).toISOString();
  const due = (await db.execute(sql`
    WITH ws AS (
      SELECT DISTINCT ON (w.id) w.id AS workspace_id, w.name AS workspace, w.slug,
        wu.name, wu.email, w.trial_ends_at,
        CASE
          WHEN w.subscription_status IN ('active','trialing','past_due') THEN NULL
          WHEN w.trial_ends_at IS NOT NULL AND w.trial_ends_at <= ${now}::timestamptz
            AND w.trial_ends_at > ${now}::timestamptz - interval '3 days'
            AND NOT ('trial_ended' = ANY(coalesce(w.lifecycle_sent, '{}'))) THEN 'trial_ended'
          WHEN w.trial_ends_at IS NOT NULL AND w.trial_ends_at > ${now}::timestamptz
            AND w.trial_ends_at <= ${now}::timestamptz + interval '3 days'
            AND NOT ('trial_ending' = ANY(coalesce(w.lifecycle_sent, '{}'))) THEN 'trial_ending'
        END AS trial_step,
        CASE
          WHEN w.widget_first_ping_at IS NULL
            AND w.slack_installed_at IS NULL
            AND w.github_installed_at IS NULL
            AND coalesce(w.discord->>'guildId', '') = ''
            AND NOT EXISTS (SELECT 1 FROM integration_connections c WHERE c.workspace_id = w.id)
            AND NOT EXISTS (SELECT 1 FROM items i WHERE i.workspace_id = w.id AND i.source IN ('import', 'canny', 'productboard', 'aha'))
            AND w.created_at <= ${now}::timestamptz - interval '2 days'
            AND w.created_at > ${now}::timestamptz - interval '7 days'
            AND NOT ('install' = ANY(coalesce(w.lifecycle_sent, '{}'))) THEN 'install'
        END AS install_step
      FROM workspaces w
      JOIN workspace_users wu ON wu.workspace_id = w.id AND wu.role = 'admin'
      ORDER BY w.id, wu.created_at
    )
    SELECT workspace_id, workspace, slug, name, email, trial_ends_at,
      coalesce(trial_step, install_step) AS step
    FROM ws WHERE coalesce(trial_step, install_step) IS NOT NULL
  `)) as unknown as Due[];

  const ops = process.env.CRUMB_OPS_EMAIL?.trim();
  const origin = originFromHeaders(new Headers());
  const dryRun = opts.dryRun || !checkinsEnabled() || !origin;
  let sent = 0;
  for (const d of dryRun ? [] : due) {
    // Claim first, so an overlapping run can't send it twice.
    const claimed = (await db.execute(sql`
      UPDATE workspaces SET lifecycle_sent = array_append(coalesce(lifecycle_sent, '{}'), ${d.step})
      WHERE id = ${d.workspace_id} AND NOT (${d.step} = ANY(coalesce(lifecycle_sent, '{}'))) RETURNING id
    `)) as unknown as unknown[];
    if (claimed.length === 0) continue;
    const copy = lifecycleCopy(d.step, { workspace: d.workspace, trialEndsAt: d.trial_ends_at }, origin!);
    const result = await sendLifecycle({
      to: d.email,
      replyTo: ops!,
      step: d.step,
      firstName: d.name.trim().split(/\s+/)[0] || "there",
      ...copy,
    }).catch((err) => ({ ok: false as const, error: String(err) }));
    if (result.ok) { sent++; continue; }
    await db.execute(sql`UPDATE workspaces SET lifecycle_sent = array_remove(lifecycle_sent, ${d.step}) WHERE id = ${d.workspace_id}`);
    log.error("lifecycle note not sent", { scope: "crumb/lifecycle", workspace: d.workspace, step: d.step, error: result.error });
  }
  return { enabled: checkinsEnabled(), dryRun, due: due.map((d) => ({ workspace: d.workspace, step: d.step })), sent };
}
