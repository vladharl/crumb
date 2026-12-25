import Link from "next/link";
import { and, eq, sql } from "drizzle-orm";
import { Btn, Card, CardHead, Ic, Pill } from "@crumb/ui";
import { db, initiatives, workspaceUsers, type Workspace } from "@crumb/db";
import { activeEmailProvider, emailConfigured } from "@/lib/email";
import { readDiscord } from "@/lib/integrations/discord-config";
import { trackersConnected } from "@/lib/tracker-sync";
import { isCloud } from "@/lib/tier";
import { readPortal } from "@/lib/portal/config";
import { teamHasAssistant } from "@/lib/assistants";
import { hasSampleData, SAMPLE_ACCOUNT_EXTERNAL_ID } from "@/lib/samples";
import { onPublicRoadmapSql } from "@/lib/roadmap";
import { clearSampleData } from "@/app/(app)/settings/sample-actions";
import { skipSetup } from "@/app/(app)/home/actions";

/**
 * Setup checklist: how far a workspace is from its first closed loop. Shown on
 * the Settings overview, and on the inbox until real feedback arrives. Steps
 * are in journey order, each derived (never stored) so the list stays honest,
 * and each row links to the page that does it. Trail-dot motif: filled ember =
 * done, hairline ring = todo.
 */

export type SetupFacts = {
  // The team works in Crumb itself: a tool is connected, the widget is live, or
  // the get started guide (/start) ended with requests coming in some other way.
  guideDone: boolean;
  // Someone on the team works with Crumb from Claude, ChatGPT or the like.
  assistant: boolean;
  widgetInstalled: boolean;
  productUrl: boolean;
  teammates: number;
  cloud: boolean;
  // A real provider (resend/smtp); null means the stdout fallback.
  emailProvider: { name: string; from: string } | null;
  roadmapPublished: boolean;
};

export type SetupStep = { title: string; detail: string; href: string; done: boolean; optional?: boolean };

export function setupSteps(f: SetupFacts): SetupStep[] {
  // Two ways in, and either one is enough. Until the team takes one, a single
  // step opens /start, which asks. After that the other goes last, as optional.
  const assistant: SetupStep = {
    title: "Add Crumb to your AI assistant",
    href: "/start?path=assistant",
    done: f.assistant,
    detail: f.assistant ? "Connected." : "ChatGPT, Claude, Cursor and others.",
  };
  const tools: SetupStep = {
    title: f.assistant ? "Connect your tools" : "Set up in Crumb",
    href: "/start?path=tools",
    done: f.guideDone,
    detail: f.guideDone
      ? "Done."
      : "Where feedback, revenue and tickets are today.",
  };
  const [way, other]: [SetupStep, SetupStep?] = f.assistant ? [assistant, tools] : f.guideDone ? [tools, assistant]
    : [{ title: "Choose how to use Crumb", href: "/start", done: false, detail: "From your AI assistant, or in Crumb." }];
  const steps: SetupStep[] = [
    way,
    {
      title: "Install the widget",
      href: "/settings/install",
      done: f.widgetInstalled,
      detail: f.widgetInstalled
        ? "Live."
        : "Add the snippet to your product.",
    },
    {
      title: "Set your Product URL",
      href: "/settings/branding",
      done: f.productUrl,
      detail: f.productUrl
        ? "Emails link back to your product."
        : "Emails need it to link back.",
    },
    {
      title: "Invite your team",
      // Opens the invite form (InvitePanel reads the param).
      href: "/settings/team?invite=1",
      done: f.teammates > 1,
      detail: f.teammates > 1
        ? `${f.teammates} teammates.`
        : "Add a teammate.",
    },
    {
      title: "Wire email delivery",
      // The Email delivery card on the Settings overview, not the install page.
      href: "/settings#email-delivery",
      done: f.emailProvider !== null,
      detail: f.emailProvider
        ? `Via ${f.emailProvider.name} (${f.emailProvider.from}).`
        : "Customers can't get email replies yet.",
    },
    {
      title: "Publish your roadmap",
      href: "/initiatives",
      done: f.roadmapPublished,
      detail: f.roadmapPublished
        ? "Published."
        : "Make a roadmap item public.",
    },
    ...(other ? [{ ...other, optional: true }] : []),
  ];
  // Crumb runs email on Cloud, so it is never a step for the customer.
  return f.cloud ? steps.filter(s => s.href !== "/settings#email-delivery") : steps;
}

// "Clear sample data". clearSampleData owns the admin check and, on success,
// revalidates every page. ponytail: the confirm is a native <details> step and a
// plain form post, so the checklist stays one server component; there's no
// pending state or toast, and a failed clear (logged server-side) just leaves
// the samples. Move to a client button with confirm() + toast if that's missed.
async function skipSetupAction() {
  "use server";
  await skipSetup();
}

async function clearSamples() {
  "use server";
  await clearSampleData();
}

export async function SetupChecklist({ workspace, isAdmin, hasSamples, hideWhenDone = false, keepForSamples = false, skippable = false }: {
  // Settings keeps the finished card while there is sample data to clear.
  keepForSamples?: boolean;
  workspace: Workspace;
  isAdmin: boolean;
  // Home offers "Skip setup", which hides the card there. Settings keeps it.
  skippable?: boolean;
  // Home shows it only while a step is left.
  hideWhenDone?: boolean;
  // Callers that already know (the inbox) pass it to skip a query.
  hasSamples?: boolean;
}) {
  const ws = workspace.id;
  const [[team], [roadmap], samples, otherTools, assistant] = await Promise.all([
    db.select({ n: sql<number>`count(*)::int` }).from(workspaceUsers).where(eq(workspaceUsers.workspaceId, ws)),
    // Only a public initiative customers can see (scheduled or shipped) counts.
    db.select({ n: sql<number>`count(*)::int` }).from(initiatives).where(and(
      eq(initiatives.workspaceId, ws),
      onPublicRoadmapSql(),
    )),
    hasSamples ?? hasSampleData(ws),
    // Tools kept in their own tables; the rest are columns on the workspace.
    db.execute<{ on: boolean; requests: boolean }>(sql`SELECT
      EXISTS (SELECT 1 FROM integration_connections WHERE workspace_id = ${ws})
      OR EXISTS (SELECT 1 FROM analytics_connections WHERE workspace_id = ${ws})
      OR EXISTS (SELECT 1 FROM signal_sources WHERE workspace_id = ${ws}) AS on,
      EXISTS (SELECT 1 FROM items i JOIN accounts a ON a.id = i.account_id
        WHERE i.workspace_id = ${ws} AND a.external_crm_id IS DISTINCT FROM ${SAMPLE_ACCOUNT_EXTERNAL_ID}) AS requests`),
    teamHasAssistant(ws),
  ]);

  const steps = setupSteps({
    // Stamped by the widget's first real GET /api/v1/me.
    widgetInstalled: workspace.widgetFirstPingAt != null,
    productUrl: Boolean(workspace.productUrl),
    teammates: team?.n ?? 0,
    cloud: isCloud(),
    emailProvider: emailConfigured() ? activeEmailProvider() : null,
    assistant,
    guideDone: Boolean(
      // Finished without a tool counts once requests have a way in, unless the
      // team took the other way.
      (!assistant && workspace.widgetFirstPingAt) ||
      (!assistant && workspace.setup?.finishedAt && (otherTools[0]?.requests || readPortal(workspace.portal).enabled)) ||
      workspace.linearInstalledAt || workspace.jiraInstalledAt || workspace.githubInstalledAt ||
      workspace.slackInstalledAt || workspace.hubspotInstalledAt || workspace.salesforceInstalledAt ||
      workspace.teamsWebhookUrl || workspace.billingStripeKey || readDiscord(workspace.discord).guildId ||
      trackersConnected(workspace.trackers).length > 0 || workspace.success?.gainsight || otherTools[0]?.on,
    ),
    roadmapPublished: (roadmap?.n ?? 0) > 0,
  });
  const needed = steps.filter(s => !s.optional);
  const doneCount = needed.filter(s => s.done).length;
  if (hideWhenDone && !(keepForSamples && samples) && doneCount === needed.length) return null;

  return (
    <Card>
      <CardHead
        title="Setup"
        after={
          <span className="row gap-2 center">
            <Pill ring>{doneCount} of {needed.length} done</Pill>
            {skippable && isAdmin && (
              <form action={skipSetupAction}>
                <Btn sm variant="ghost" type="submit">Skip setup</Btn>
              </form>
            )}
          </span>
        }
      />
      <div className="col">
        {steps.map(s => (
          <Link
            key={s.title}
            href={s.href}
            className="row gap-3"
            style={{
              alignItems: "flex-start",
              padding: "14px 18px",
              borderTop: "var(--border)",
              textDecoration: "none",
              color: "inherit",
            }}
          >
            {s.done ? (
              <span aria-hidden style={{
                width: 12, height: 12, borderRadius: 999, background: "var(--green)",
                flexShrink: 0, marginTop: 4,
              }} />
            ) : (
              <span aria-hidden style={{
                width: 12, height: 12, borderRadius: 999, border: "1.5px solid var(--hair-strong)",
                flexShrink: 0, marginTop: 4,
              }} />
            )}
            <div className="col gap-1 grow">
              <span className="row gap-2 center text-sm fw-med">{s.title}{s.optional && !s.done && <Pill>Optional</Pill>}</span>
              <span className="text-xs muted" style={{ lineHeight: 1.5 }}>{s.detail}</span>
            </div>
            <span className="text-xs muted row gap-1 center" style={{ flexShrink: 0, marginTop: 2 }}>
              {s.done ? "Done" : "Set up"}
              <Ic.chevR style={{ width: 10, height: 10 }} />
            </span>
          </Link>
        ))}
        {samples && (
          <div className="col gap-3" style={{ padding: "14px 18px", borderTop: "var(--border)" }}>
            <p className="text-xs muted note">
              Your inbox has sample feedback.
            </p>
            {isAdmin && (
              <details>
                <summary className="btn sm">Clear sample data</summary>
                <form action={clearSamples} className="row gap-3 center" style={{ marginTop: 10, flexWrap: "wrap" }}>
                  <span className="text-xs">This removes the sample customer and all its feedback for everyone. It can’t be undone.</span>
                  <Btn sm variant="danger" type="submit">Yes, clear it</Btn>
                </form>
              </details>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}
