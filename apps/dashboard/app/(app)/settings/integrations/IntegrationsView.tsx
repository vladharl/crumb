import { isDemo } from "@/lib/demo";
import type { ReactNode } from "react";
import { headers } from "next/headers";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { db, accounts, analyticsConnections, billingCustomers, cohorts as cohortsTable, itemTickets } from "@crumb/db";
import { Card, CardHead, Pill } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { isCloud } from "@/lib/tier";
import { SelfHostSetup } from "./SelfHostSetup";
import type { Provider } from "@/lib/integrations/state";
import { originFromHeaders } from "@/lib/origin";
import { formatDate } from "@/lib/timefmt";
import { hasFeature, integrationsAllowed, workspacePlan } from "@/lib/entitlements";
import { slackConfigured } from "@/lib/slack/install";
import { linearConfigured } from "@/lib/integrations/linear";
import { jiraConfigured, statusSyncReady as jiraStatusSyncReady } from "@/lib/integrations/jira";
import { githubConfigured } from "@/lib/integrations/github";
import { readGithubIngest } from "@/lib/integrations/github-ingest-config";
import { GithubIngestCard } from "./GithubIngestCard";
import { StatusPicker, type IntegrationShow } from "./StatusPicker";
import { IntegrationTiles, type Tile, type TileApp } from "./IntegrationTiles";
import { discordConfigured } from "@/lib/integrations/discord";
import { readDiscord } from "@/lib/integrations/discord-config";
import { ConnectDiscordButton, DiscordSettings } from "./DiscordActions";
import { crmConfigured, getCrmAdapter } from "@/lib/integrations/crm";
import { ConnectSlackButton, DisconnectSlackButton } from "./SlackActions";
import { ConnectLinearButton, DisconnectLinearButton } from "./LinearActions";
import { TrackerDefaultPicker } from "./TrackerDefaultPicker";
import { ConnectJiraButton, DisconnectJiraButton, JiraSitePicker } from "./JiraActions";
import { ConnectGithubButton, DisconnectGithubButton } from "./GithubActions";
import { FixSetup } from "./FixSetup";
import { FixAuto } from "./FixAuto";
import { readFixAuto } from "@/lib/fix/auto";
import { fixAvailable } from "@/lib/fix/run";
import {
  ConnectHubspotButton, DisconnectHubspotButton,
  ConnectSalesforceButton, DisconnectSalesforceButton,
  SyncCrmButton, CrmArrFieldPicker,
} from "./CrmActions";
import { ConnectTeamsForm, TeamsConnectedActions } from "./TeamsActions";
import { SessionRecordToggle } from "./SessionRecordToggle";
import { retentionDaysForPlan } from "@/lib/replay/sweep";
import { FeedbackConnectors } from "./FeedbackConnectors";
import { listConnections } from "@/lib/integrations/feedback/connections";
import { disconnectNotice } from "@/lib/integrations/revoke";
import { UpgradeNotice } from "@/components/UpgradeNotice";
import { TwoWaySync } from "./TwoWaySync";
import { SalesforceTwoWay, type SalesforceCounts } from "./SalesforceTwoWay";
import { SALESFORCE_PACKAGE_INSTALL_URL } from "@/lib/integrations/crm/salesforce-package";
import { resolveCrmSync } from "@/lib/integrations/crm/config";
import { crmSyncState } from "@/lib/integrations/crm/sync";
import { listFields } from "@/lib/custom-fields-db";
import { getPerms } from "@/lib/permissions-server";
import { can } from "@/lib/permissions";
import { formatArr } from "@/lib/priority";
import { HIDDEN_ARR } from "@/lib/arr-mask";
import { resolveSyncConfig } from "@/lib/ticket-sync-config";
import { open as openSealed } from "@/lib/crypto-at-rest";
import { describeKey } from "@/lib/integrations/billing/stripe";
import { StripeConnectForm, StripeSyncButton, DisconnectStripeButton, StripeUnmatched } from "./StripeCard";
import { AzureDevopsConnectForm, ServicenowConnectForm, DisconnectTrackerButton } from "./TrackerCards";
import { ServicenowCases } from "./ServicenowCases";
import { GainsightConnectForm, GainsightActions } from "./GainsightCard";
import { GS_DEFAULT_FIELDS } from "@/lib/integrations/gainsight";
import { SN_TABLES } from "@/lib/integrations/servicenow";
import { AnalyticsConnectForm, AnalyticsConnection, type AnalyticsView } from "./CohortCard";
import type { AnalyticsConfig, AnalyticsProvider } from "@/lib/integrations/analytics/types";


// What a callback's ?{provider}={code} means, in words. `operator` is the next
// step for whoever runs the server, added on self-host only: Cloud admins
// can't change Crumb's own app credentials.
type BannerCopy = { kind: "ok" | "err"; text: string; operator?: string };

// Every callback's session check (lib/integrations/callback.ts), and the
// failures each OAuth provider shares.
const SESSION_BANNER: Record<string, BannerCopy> = {
  error_wrong_workspace: { kind: "err", text: "You're signed in to a different workspace than the one that started this connection. Switch workspaces and connect again." },
  error_forbidden:       { kind: "err", text: "Only workspace admins can finish connecting an integration." },
  error_bad_state:       { kind: "err", text: "This connection couldn't be verified, or it took too long. Start it again from this page." },
  error_workspace_gone:  { kind: "err", text: "This workspace couldn't be found while finishing the connection." },
};

const SLACK_BANNER: Record<string, BannerCopy> = {
  ...SESSION_BANNER,
  connected:                  { kind: "ok",  text: "Slack connected. Teammates can now choose Slack for their alerts in their notification settings." },
  error_missing_params:       { kind: "err", text: "Slack didn't send back everything Crumb needs. Please try again." },
  error_exchange_failed:      { kind: "err", text: "Slack didn't accept the connection. Please try again.", operator: "If it keeps failing, check the Slack app's client secret and scopes." },
  error_team_already_connected: { kind: "err", text: "That Slack workspace is already connected to another Crumb workspace. Disconnect it there first." },
};

const LINEAR_BANNER: Record<string, BannerCopy> = {
  ...SESSION_BANNER,
  connected:             { kind: "ok",  text: "Linear connected. From any thread, click Create ticket in the Engineering panel to push the request out." },
  error_missing_params:  { kind: "err", text: "Linear didn't send back everything Crumb needs. Please try again." },
  error_exchange_failed: { kind: "err", text: "Linear didn't accept the connection. Please try again.", operator: "If it keeps failing, check the Linear app's client secret and redirect URL." },
};

const JIRA_BANNER: Record<string, BannerCopy> = {
  ...SESSION_BANNER,
  connected:               { kind: "ok",  text: "Jira connected. From any thread, click Create ticket in the Engineering panel to push the request out." },
  connected_no_sync:       { kind: "ok",  text: "Jira connected, but status sync couldn't be set up. Reconnect to try again. Creating tickets works." },
  pick_site:               { kind: "ok",  text: "Jira connected. Your Atlassian login reaches more than one Jira site, so choose the one this workspace uses below." },
  error_missing_params:    { kind: "err", text: "Jira didn't send back everything Crumb needs. Please try again." },
  error_exchange_failed:   { kind: "err", text: "Atlassian didn't accept the connection. Please try again.", operator: "If it keeps failing, check the Atlassian app's client secret and callback URL." },
  error_resources_failed:  { kind: "err", text: "Couldn't find your Jira site after connecting. Check that your Atlassian login can reach at least one Jira site." },
  error_no_resources:      { kind: "err", text: "Your Atlassian login can't reach any Jira site. Connect with an account that can." },
};

const GITHUB_BANNER: Record<string, BannerCopy> = {
  ...SESSION_BANNER,
  connected:           { kind: "ok",  text: "GitHub connected. Create issues from any thread, and choose the repository new issues start in below." },
  error_missing_params:{ kind: "err", text: "GitHub didn't send back everything Crumb needs. Please try again." },
  error_meta_failed:   { kind: "err", text: "Crumb couldn't read that GitHub installation. Please try again.", operator: "If it keeps failing, check the GitHub App's private key." },
  error_install_taken: { kind: "err", text: "That GitHub installation is already connected to another Crumb workspace." },
  error_not_owner:     { kind: "err", text: "GitHub couldn't confirm you can access that installation. Start again from this page, and if the app was installed before, reinstall it.", operator: "This check needs the GitHub App's client ID and secret, with user authorization during installation turned on." },
  // GitHub's setup_action=request: a member asked an organization owner to install the app.
  error_request:       { kind: "ok",  text: "GitHub sent your install request to an organization owner. Once they approve it, connect again from this page." },
};

const DISCORD_BANNER: Record<string, BannerCopy> = {
  ...SESSION_BANNER,
  connected:            { kind: "ok",  text: "Discord connected. Choose the forums and channels Crumb reads below." },
  error_missing_params: { kind: "err", text: "Discord didn't send back everything Crumb needs. Please try again." },
  error_exchange_failed:{ kind: "err", text: "Crumb couldn't finish connecting to Discord. Please try again.", operator: "If it keeps failing, check DISCORD_CLIENT_SECRET and that the redirect URL is listed on the Discord app's OAuth2 page." },
  error_install_taken:  { kind: "err", text: "That Discord server is already connected to another Crumb workspace." },
};

const CRM_BANNER: Record<string, BannerCopy> = {
  ...SESSION_BANNER,
  connected:             { kind: "ok",  text: "CRM connected. Accounts are syncing to the Accounts page. ARR syncs from the field chosen below, and manually set ARR is never overwritten." },
  error_missing_params:  { kind: "err", text: "The CRM didn't send back everything Crumb needs. Please try again." },
  error_exchange_failed: { kind: "err", text: "The CRM didn't accept the connection. Please try again.", operator: "If it keeps failing, check the CRM app's client secret and redirect URL." },
};

// The banner for a callback result, or null. A code with no copy (whatever a
// provider put in its own `error`) never reaches the page as-is.
function bannerFor(map: Record<string, BannerCopy>, code: string | undefined, name: string, cloud: boolean): BannerCopy | null {
  if (!code) return null;
  const b: BannerCopy = map[code] ?? {
    kind: "err",
    text: code === "error_access_denied"
      ? `Connecting ${name} was cancelled, so nothing changed.`
      : `${name} didn't finish connecting. Please try again.`,
  };
  return { kind: b.kind, text: !cloud && b.operator ? `${b.text} ${b.operator}` : b.text };
}

// A provider this server has no app credentials for: muted, so it never reads
// as Connected. The card body says what that means for whoever's looking.
// Neither does an install the plan no longer covers (a Cloud downgrade keeps
// it, so an upgrade picks up where it left off): Paused, with a PausedNote.
function connectionPill(installed: boolean, canInstall: boolean, paused: boolean) {
  if (installed) return paused ? <Pill variant="muted">Paused</Pill> : <Pill ring ringFill>Connected</Pill>;
  return canInstall ? <Pill>Not connected</Pill> : <Pill variant="muted">Not set up</Pill>;
}

function PausedNote({ children }: { children: ReactNode }) {
  return <p className="text-xs muted note">Paused: your plan no longer includes integrations, so {children}.</p>;
}

// Why a card that isn't connected has no Connect button, in plain words. Not
// set up: the server has no app for the provider, and only admins on
// self-host (the people who run the server) see how to add one, env var names
// and all. Set up: the viewer isn't an admin.
function ConnectNote({ name, provider, canInstall, isAdmin, cloud, origin }: {
  name: string;
  provider: Provider;
  canInstall: boolean;
  isAdmin: boolean;
  cloud: boolean;
  origin: string | null;
}) {
  const note = { margin: 0, lineHeight: 1.55 } as const;
  if (canInstall) return isAdmin ? null : <p className="text-xs muted" style={note}>Only workspace admins can connect {name}.</p>;
  return (
    <>
      <p className="text-xs muted" style={note}>
        {cloud
          ? "Not set up on this server yet."
          : isAdmin
            ? `Not set up on this server yet. Create a ${name} app with the values below, give Crumb its keys, and restart.`
            : "Not set up on this server yet. Whoever runs Crumb for your team can turn it on."}
      </p>
      {!cloud && isAdmin && <SelfHostSetup provider={provider} origin={origin} />}
    </>
  );
}

function Banner({ kind, text }: { kind: "ok" | "err"; text: string }) {
  return (
    <div className="text-sm" style={{
      background: kind === "ok" ? "var(--surface-2)" : "var(--err-bg)",
      border: `1px solid ${kind === "ok" ? "var(--hair)" : "var(--err-border)"}`,
      color: kind === "ok" ? "var(--ink)" : "var(--err-text)",
      borderRadius: "var(--r-sm)",
      padding: "10px 12px",
      lineHeight: 1.55,
    }}>
      {text}
    </div>
  );
}

export type IntegrationsSearch = { slack?: string; linear?: string; jira?: string; github?: string; hubspot?: string; salesforce?: string; discord?: string; show?: string };

// Two pages share this view. "sources" lists where feedback comes from
// (Settings > Sources); "tools" lists the tools Crumb works with after that:
// trackers, revenue, usage and alerts (Settings > Integrations).
export async function IntegrationsView({
  searchParams,
  view,
}: {
  searchParams: IntegrationsSearch;
  view: "sources" | "tools";
}) {
  const { workspace: ws, user } = await getActiveSession();
  const cloud = isCloud();
  const isAdmin = user.role === "admin";
  // Origin for the self-host setup helper's callback/webhook URLs.
  const origin = originFromHeaders(headers());
  // Per-workspace entitlements. Self-host: integrations stay creds-gated
  // (integrationsAllowed → true); AI/session-record off. Cloud: plan-gated.
  const integrationsEntitled = integrationsAllowed(ws);
  const sessionRecordEntitled = hasFeature(ws, "session_record");
  const replayRetentionDays = retentionDaysForPlan(workspacePlan(ws));
  // On Cloud, integrations need the plan; surface that distinctly from the
  // self-host "set ENV creds" message.
  const integrationsPlanLocked = cloud && !integrationsEntitled;

  // The demo has no tokens; its install dates alone show these as connected.
  const demo = isDemo(ws);
  const slackInstalled = !!ws.slackBotToken || (demo && !!ws.slackInstalledAt);
  const slackCanInstall = slackConfigured();
  const slackBanner = bannerFor(SLACK_BANNER, searchParams.slack, "Slack", cloud);

  const linearInstalled = !!ws.linearAccessToken;
  const linearCanInstall = linearConfigured();
  const linearBanner = bannerFor(LINEAR_BANNER, searchParams.linear, "Linear", cloud);

  const jiraInstalled = !!ws.jiraAccessToken || (demo && !!ws.jiraInstalledAt);
  const jiraCanInstall = jiraConfigured();
  const jiraStatusSync = jiraStatusSyncReady(ws);
  const jiraBanner = bannerFor(JIRA_BANNER, searchParams.jira, "Jira", cloud);

  const githubInstalled = !!ws.githubAppInstallId || (demo && !!ws.githubInstalledAt);
  const githubCanInstall = githubConfigured();
  const githubBanner = bannerFor(GITHUB_BANNER, searchParams.github, "GitHub", cloud);

  // Azure DevOps and ServiceNow: a stored connection, broken once the
  // tracker refuses its credential (the card then asks for a new one).
  const ado = ws.trackers?.azureDevops ?? null;
  const sn = ws.trackers?.servicenow ?? null;
  const gs = ws.success?.gainsight ?? null;
  const trackerLinks = ado || sn
    ? Object.fromEntries((await db
        .select({ provider: itemTickets.provider, n: sql<number>`COUNT(*)::int` })
        .from(itemTickets)
        .where(and(eq(itemTickets.workspaceId, ws.id), sql`${itemTickets.provider} IN ('azure_devops', 'servicenow')`))
        .groupBy(itemTickets.provider)).map(r => [r.provider, r.n]))
    : {};
  const trackerState = (c: { brokenAt?: string | null } | null): TileApp["state"] => (c?.brokenAt ? "fix" : c ? "on" : "off");
  const linkedLine = (n: number | undefined) => (n ? `${n} ${n === 1 ? "request links" : "requests link"} a ticket here.` : "No tickets linked yet.");

  const discord = readDiscord(ws.discord);
  const discordInstalled = !!discord.guildId;
  const discordCanInstall = discordConfigured();
  const discordBanner = bannerFor(DISCORD_BANNER, searchParams.discord, "Discord", cloud);

  // CRM: account count + last sync per provider, for the connected-state copy.
  const crmStatRows = await db
    .select({
      provider: accounts.externalCrmProvider,
      count: sql<number>`COUNT(*)::int`,
      lastSync: sql<Date | null>`MAX(${accounts.crmSyncedAt})`,
    })
    .from(accounts)
    .where(and(eq(accounts.workspaceId, ws.id), isNotNull(accounts.externalCrmProvider)))
    .groupBy(accounts.externalCrmProvider);
  const crmStats = Object.fromEntries(crmStatRows.map(r => [r.provider, { count: r.count, lastSync: r.lastSync }]));
  const fmtSync = (d: Date | null | undefined) => (d ? formatDate(d) : null);

  const hubspotInstalled = !!ws.hubspotAccessToken;
  const hubspotCanInstall = crmConfigured("hubspot");
  const hubspotArrField = getCrmAdapter("hubspot").arrField(ws);
  const hubspotBanner = bannerFor(CRM_BANNER, searchParams.hubspot, "HubSpot", cloud);

  const salesforceInstalled = !!ws.salesforceAccessToken || (demo && !!ws.salesforceInstalledAt);
  const salesforceCanInstall = crmConfigured("salesforce");
  const salesforceArrField = getCrmAdapter("salesforce").arrField(ws);
  const salesforceBanner = bannerFor(CRM_BANNER, searchParams.salesforce, "Salesforce", cloud);
  const salesforceTwoWay = salesforceInstalled ? await loadSalesforceTwoWay(ws.id) : null;
  const showArr = can(await getPerms(), "arr.view");
  const stripe = ws.billingStripeKey ? await stripeCardData(ws.id) : null;
  let stripeKeyLabel = "key";
  try { if (ws.billingStripeKey) stripeKeyLabel = describeKey(openSealed(ws.billingStripeKey)); } catch { /* unreadable key: the sync says so */ }

  // Inbound feedback connectors (Autopilot). Creds-gated like the rest; the AI
  // new-and-relevant filter additionally needs the "ai" feature (Cloud). On a
  // plan without integrations, existing connections still show, paused, so
  // they can be disconnected.
  const feedbackConnections = await listConnections(ws.id);

  // Product analytics (PostHog, Amplitude): cohorts to filter requests by.
  const [analyticsRows, cohortRows] = await Promise.all([
    db.select().from(analyticsConnections).where(eq(analyticsConnections.workspaceId, ws.id)),
    db.select().from(cohortsTable).where(eq(cohortsTable.workspaceId, ws.id)),
  ]);
  const analytics: AnalyticsView[] = analyticsRows
    .sort((a, b) => a.provider.localeCompare(b.provider))
    .map((c) => {
      const cfg = (c.config ?? {}) as AnalyticsConfig;
      return {
        provider: c.provider as AnalyticsProvider,
        region: cfg.region ?? "us",
        projectId: cfg.projectId ?? null,
        lastSynced: fmtSync(c.lastSyncedAt),
        error: c.error,
        cohorts: cohortRows.filter((k) => k.connectionId === c.id)
          .sort((a, b) => Number(b.selected) - Number(a.selected) || a.name.localeCompare(b.name))
          .map((k) => ({ id: k.id, name: k.name, size: k.size, matched: k.matched, selected: k.selected, error: k.error })),
      };
    });
  const analyticsOn = new Set(analytics.map((a) => a.provider));
  const aiEnabled = hasFeature(ws, "ai");

  // An integration Crumb disconnected on its own (its access was revoked):
  // a Reconnect banner on its card until it's connected again.
  const notice = (provider: Parameters<typeof disconnectNotice>[1]) => {
    const n = disconnectNotice(ws, provider);
    return n && <Banner kind="err" text={n.text} />;
  };

  const teamsConnected = !!ws.teamsWebhookUrl;

  // The overview at the top: every integration by the job it does, with its
  // state, each linking down to its card. Slack's card sits in Sources; the
  // Alerts tile links there because Slack both captures feedback and carries alerts.
  const state = (installed: boolean, provider?: Provider): TileApp["state"] =>
    provider && disconnectNotice(ws, provider) ? "fix" : installed ? "on" : "off";
  const feedbackOn = new Set(feedbackConnections.map((c) => c.provider));
  const allTiles: Tile[] = [
    { id: "site", title: "Your site and app", tint: "mint", apps: [
      { name: "Widget", href: "/settings/install", state: "link" },
      { name: "Mobile SDKs", href: "/settings/install#mobile-sdks", state: "link" },
      { name: "Ideas portal", href: "/settings/portal", state: "link" },
      ...(cloud ? [{ name: "Crumb Line", href: "/settings/line", state: "link" as const }] : []),
    ] },
    { id: "capture", title: "Chat, support and email", tint: "blue", apps: [
      { name: "Slack", href: "#slack", state: state(slackInstalled, "slack") },
      { name: "Intercom", href: "#intercom", state: state(feedbackOn.has("intercom")) },
      { name: "Discord", href: "#discord", state: state(discordInstalled, "discord") },
      { name: "GitHub community", href: githubInstalled ? "#github-community" : "/settings/integrations#github", state: state(githubInstalled && !!readGithubIngest(ws.githubIngest).repos.length, "github") },
      { name: "Zendesk", href: "#zendesk", state: state(feedbackOn.has("zendesk")) },
      { name: "Freshdesk", href: "#freshdesk", state: state(feedbackOn.has("freshdesk") || feedbackOn.has("freshchat")) },
      { name: "Gong", href: "#gong", state: state(feedbackOn.has("gong")) },
      { name: "Pendo", href: "#pendo", state: state(feedbackOn.has("pendo")) },
      { name: "Qualtrics", href: "#qualtrics", state: state(feedbackOn.has("qualtrics")) },
      { name: "Outlook", href: "#outlook", state: "link" },
      { name: "Browser extension", href: "#browser-extension", state: "link" },
    ] },
    { id: "reviews", title: "Reviews and posts", tint: "lilac", apps: [
      { name: "App Store and TestFlight", href: "#reviews", state: "link" },
      { name: "Google Play", href: "#reviews", state: "link" },
      { name: "Reddit, X and Discourse", href: "#reviews", state: "link" },
      { name: "File upload", href: "#reviews", state: "link" },
    ] },
    { id: "ship", title: "Ship", tint: "peach", apps: [
      { name: "Linear", href: "#linear", state: state(linearInstalled, "linear") },
      { name: "Jira", href: "#jira", state: state(jiraInstalled, "jira") },
      { name: "GitHub issues", href: "#github", state: state(githubInstalled, "github") },
      { name: "Azure DevOps", href: "#azure-devops", state: trackerState(ado) },
      { name: "ServiceNow", href: "#servicenow", state: trackerState(sn) },
    ] },
    { id: "revenue", title: "Revenue", tint: "mint", apps: [
      { name: "Salesforce", href: "#salesforce", state: state(salesforceInstalled, "salesforce") },
      { name: "Stripe", href: "#stripe", state: state(!!stripe) },
      { name: "HubSpot", href: "#hubspot", state: state(hubspotInstalled, "hubspot") },
      { name: "Gainsight", href: "#gainsight", state: trackerState(gs) },
    ] },
    { id: "usage", title: "Usage", tint: "blue", apps: [
      { name: "PostHog", href: "#product-analytics", state: state(analyticsOn.has("posthog")) },
      { name: "Amplitude", href: "#product-analytics", state: state(analyticsOn.has("amplitude")) },
    ] },
    { id: "alerts", title: "Alerts", tint: "butter", apps: [
      { name: "Slack", href: "/settings/sources#slack", state: state(slackInstalled, "slack") },
      { name: "Microsoft Teams", href: "#teams", state: state(teamsConnected) },
    ] },
    { id: "build", title: "Build your own", tint: "lilac", apps: [
      { name: "Webhooks", href: "/settings/webhooks", state: "link" },
      { name: "API keys", href: "/settings/api-keys", state: "link" },
    ] },
  ];
  const tiles = allTiles.filter((t) => (view === "sources" ? ["site", "capture", "reviews"] : ["ship", "revenue", "usage", "alerts", "build"]).includes(t.id));

  // Show: one dropdown filters the page by state. Hiding is plain CSS on
  // ids, so the cards render as usual and keep their own state.
  const show: IntegrationShow = (["on", "fix", "off"] as const).find((v) => v === searchParams.show) ?? "all";
  const cardState: Record<string, TileApp["state"]> = {
    slack: state(slackInstalled, "slack"),
    discord: state(discordInstalled, "discord"),
    "github-community": state(readGithubIngest(ws.githubIngest).repos.length > 0, "github"),
    zendesk: state(feedbackOn.has("zendesk")),
    freshdesk: state(feedbackOn.has("freshdesk")),
    freshchat: state(feedbackOn.has("freshchat")),
    intercom: state(feedbackOn.has("intercom")),
    gong: state(feedbackOn.has("gong")),
    pendo: state(feedbackOn.has("pendo")),
    qualtrics: state(feedbackOn.has("qualtrics")),
    linear: state(linearInstalled, "linear"),
    jira: state(jiraInstalled, "jira"),
    github: state(githubInstalled, "github"),
    "azure-devops": trackerState(ado),
    servicenow: trackerState(sn),
    salesforce: state(salesforceInstalled, "salesforce"),
    hubspot: state(hubspotInstalled, "hubspot"),
    stripe: state(!!stripe),
    gainsight: trackerState(gs),
    teams: state(teamsConnected),
    "product-analytics": state(analytics.length > 0),
  };
  // Cards that render only in some setups count only when they are there.
  if (isAdmin && integrationsEntitled && (linearInstalled || (jiraInstalled && !!ws.jiraCloudId))) cardState["two-way-sync"] = "on";
  if (!(githubInstalled && isAdmin && integrationsEntitled)) delete cardState["github-community"];
  const feedbackIds = ["zendesk", "freshdesk", "freshchat", "intercom", "gong", "pendo", "qualtrics"];
  const groupIds: Record<string, string[]> = {
    "grp-capture": ["slack", "discord", "github-community", "feedback-sources", "session-record"],
    "grp-ship": ["linear", "jira", "two-way-sync", "github", "azure-devops", "servicenow"],
    "grp-revenue": ["salesforce", "hubspot", "stripe", "gainsight"],
    "grp-usage": ["product-analytics"],
    "grp-alerts": ["teams"],
  };
  const keep = (id: string) =>
    id === "feedback-sources"
      ? (integrationsEntitled || feedbackConnections.length > 0) && feedbackIds.some((f) => cardState[f] === show)
      : cardState[id] === show;
  const hidden = show === "all" ? [] : [
    ...Object.keys(cardState).filter((id) => cardState[id] !== show),
    ...["session-record", "feedback-sources", "outlook", "browser-extension"].filter((id) => !keep(id)),
    ...Object.keys(groupIds).filter((g) => !groupIds[g].some(keep)),
  ];
  const tileApps = tiles.flatMap((t) => t.apps).filter((a) => a.state !== "link");
  const counts: Record<IntegrationShow, number> = {
    all: tileApps.length,
    on: tileApps.filter((a) => a.state === "on").length,
    fix: tileApps.filter((a) => a.state === "fix").length,
    off: tileApps.filter((a) => a.state === "off").length,
  };
  const shownTiles = show === "all" ? tiles : tiles
    .map((t) => ({ ...t, apps: t.apps.filter((a) => a.state === show) }))
    .filter((t) => t.apps.length > 0);

  return (
    <>
      {integrationsPlanLocked && <UpgradeNotice feature="integrations" isAdmin={isAdmin} />}
      {hidden.length > 0 && <style>{`${hidden.map((id) => `#${id}`).join(", ")} { display: none !important; }`}</style>}

      <div className="int-show">
        <StatusPicker show={show} counts={counts} />
      </div>

      {shownTiles.length > 0
        ? <IntegrationTiles tiles={shownTiles} />
        : <p className="text-sm note">Nothing here.</p>}

      {view === "sources" && (
      <section id="grp-capture" className="int-group" aria-labelledby="g-capture">
        <h2 id="g-capture" className="int-group-title">Chat, support and email</h2>
      {/* ─── Slack (your team's alerts, /crumb, @mention sizing) ─ */}
      <Card id="slack">
        <CardHead
          title="Slack"
          after={
            connectionPill(slackInstalled, slackCanInstall, !integrationsEntitled)
          }
        />
        <div className="card-body col gap-3">
          {slackBanner && <Banner kind={slackBanner.kind} text={slackBanner.text} />}

          {slackInstalled ? (
            <>
              <p className="text-sm note">
                Connected to <strong style={{ fontWeight: 500 }}>{ws.slackTeamName ?? "Slack"}</strong>
                {ws.slackInstalledAt && (
                  <> since {formatDate(ws.slackInstalledAt)}</>
                )}.
              </p>
              {integrationsEntitled ? (
                <p className="text-xs muted note">
                  Teammates who pick Slack in <a href="/settings/notifications" style={{ color: "var(--ink)" }}>notifications</a> get alerts as DMs. Type <span className="mono">/crumb</span> in Slack to capture feedback.
                </p>
              ) : (
                <PausedNote><span className="mono">/crumb</span> doesn&apos;t work and alerts go by email instead of Slack DMs</PausedNote>
              )}
              {isAdmin
                ? <DisconnectSlackButton teamName={ws.slackTeamName} />
                : <p className="text-xs muted" style={{ margin: 0 }}>Only workspace admins can disconnect.</p>}
            </>
          ) : (
            <>
              {notice("slack")}
              <ConnectNote name="Slack" provider="slack" canInstall={slackCanInstall} isAdmin={isAdmin} cloud={cloud} origin={origin} />
              <div className="row gap-2">
                {isAdmin && slackCanInstall && integrationsEntitled
                  ? <ConnectSlackButton />
                  : null}
              </div>
            </>
          )}
        </div>
      </Card>
      {/* ─── Discord (community ingest) ─────────────────────── */}
      <Card id="discord">
        <CardHead title="Discord" after={connectionPill(discordInstalled, discordCanInstall, !integrationsEntitled)} />
        <div className="card-body col gap-3">
          {discordBanner && <Banner kind={discordBanner.kind} text={discordBanner.text} />}
          {discordInstalled ? (
            <>
              <p className="text-sm note">
                Added to <strong style={{ fontWeight: 500 }}>{discord.guildName ?? "your server"}</strong>
                {discord.installedAt && <> since {formatDate(new Date(discord.installedAt))}</>}.
                New posts in the forums below, and channel messages that get the reaction, come into the inbox.
              </p>
              {!integrationsEntitled && <PausedNote>nothing comes in from Discord</PausedNote>}
              {isAdmin
                ? <DiscordSettings initial={discord} />
                : <p className="text-xs muted" style={{ margin: 0 }}>Only workspace admins can change this.</p>}
            </>
          ) : (
            <>
              {notice("discord")}
              <p className="text-sm note">Bring ideas from your community server into the inbox.</p>
              <ConnectNote name="Discord" provider="discord" canInstall={discordCanInstall} isAdmin={isAdmin} cloud={cloud} origin={origin} />
              {isAdmin && discordCanInstall && integrationsEntitled && <div className="row gap-2"><ConnectDiscordButton /></div>}
            </>
          )}
        </div>
      </Card>
      {/* ─── Outlook add-in (reps log emails as requests) ───── */}
      <Card id="outlook">
        <CardHead title="Outlook" after={<Pill>Add-in</Pill>} />
        <div className="card-body col gap-3">
          <p className="text-sm note">See what a sender&apos;s account asked for, and log an email as a request, from the reading pane.</p>
          <div className="row gap-2">
            <a className="btn sm" href="/addins/outlook/manifest.xml" download="crumb-outlook.xml">Download add-in</a>
          </div>
          <details>
            <summary className="text-xs" style={{ cursor: "pointer", color: "var(--ink)" }}>How to add it</summary>
            <ol className="text-xs muted" style={{ margin: "8px 0 0", paddingLeft: 18, lineHeight: 1.6 }}>
              <li>For your whole company: Microsoft 365 admin center, Settings, Integrated apps, Upload custom apps.</li>
              <li>For yourself: Outlook, Get add-ins, My add-ins, Add a custom add-in, Add from file.</li>
              <li>Open an email, click Crumb, and paste a key from <a href="/settings/api-keys" style={{ color: "var(--ink)" }}>API keys</a>.</li>
            </ol>
          </details>
        </div>
      </Card>
      {/* ─── Browser extension (Chrome, Edge) ───────────────── */}
      <Card id="browser-extension">
        <CardHead title="Browser extension" after={<Pill>Chrome, Edge</Pill>} />
        <div className="card-body col gap-3">
          <p className="text-sm note">Send feedback from any web page, with the text you selected, and see what that customer already asked for.</p>
          <div className="row gap-2">
            <a className="btn sm" href="/addins/browser/crumb-extension.zip" download="crumb-extension.zip">Download extension</a>
          </div>
          <details>
            <summary className="text-xs" style={{ cursor: "pointer", color: "var(--ink)" }}>How to add it</summary>
            <ol className="text-xs muted" style={{ margin: "8px 0 0", paddingLeft: 18, lineHeight: 1.6 }}>
              <li>Unzip it. Open chrome://extensions or edge://extensions and turn on Developer mode.</li>
              <li>Click Load unpacked and pick the unzipped folder.</li>
              <li>Click Crumb in the toolbar. Enter <span className="mono">{origin ?? "this Crumb address"}</span> and a key from <a href="/settings/api-keys" style={{ color: "var(--ink)" }}>API keys</a>.</li>
            </ol>
          </details>
        </div>
      </Card>
      {githubInstalled && isAdmin && integrationsEntitled && (
        <GithubIngestCard initial={readGithubIngest(ws.githubIngest)} account={ws.githubAppInstallAccount} />
      )}
      {/* ─── Inbound feedback connectors (Autopilot) ─────────── */}
      {(integrationsEntitled || feedbackConnections.length > 0) && (
        <FeedbackConnectors
          connections={feedbackConnections}
          canManage={isAdmin}
          aiEnabled={aiEnabled}
          paused={!integrationsEntitled}
        />
      )}
      {/* ─── Session record (Cloud) ────────────────────────── */}
      <Card id="session-record">
        <CardHead
          title="Session record"
          after={
            sessionRecordEntitled
              ? (ws.sessionRecordEnabled ? <Pill ring ringFill>On</Pill> : <Pill>Off</Pill>)
              : <Pill variant="muted">{cloud ? "Growth plan" : "Cloud only"}</Pill>
          }
        />
        <div className="card-body col gap-3">
          <details>
          <summary className="text-xs" style={{ cursor: "pointer", color: "var(--ink)" }}>What&apos;s recorded</summary>
          <p className="text-xs muted" style={{ margin: "8px 0 0", lineHeight: 1.55 }}>
            <strong style={{ fontWeight: 500 }}>When:</strong> while this is on, the widget keeps the last 2 minutes of each identified visitor's session in their browser's memory, from page load. Nothing is sent or stored until they tick "Record my session"; then those minutes go along, so the replay shows what happened before they opened the form. Unticking stops it and drops what was in memory.{" "}
            <strong style={{ fontWeight: 500 }}>What's recorded:</strong> the page as the customer sees it, their clicks and scrolling, and each network request's method, URL, status and timing, with secret-looking query values (tokens, passwords, keys) redacted. Request and response bodies are left out unless your embed sets <span className="mono">data-record-network-bodies="true"</span>; then they're kept, with secret-looking form, query and JSON values redacted. Text typed into form fields, password and email fields included, is masked; rich-text editors and hidden inputs record as-is unless you mark them (below). Sessions cap at 10 MB / 5,000 events / 30 minutes and {replayRetentionDays > 0 ? `are deleted after ${replayRetentionDays} days by the cleanup job` : "are kept indefinitely"}.
          </p>
          <p className="text-xs muted" style={{ margin: "8px 0 0", lineHeight: 1.55 }}>
            <strong style={{ fontWeight: 500 }}>Heads up:</strong> if your site uses a strict Content-Security-Policy (<span className="mono">script-src 'self'</span>), the recorder bundle won't load. Allow this dashboard's origin in <span className="mono">script-src</span>. To opt out specific UI from recording, add <span className="mono">class="crumb-block"</span> (skip the whole subtree) or <span className="mono">class="crumb-mask"</span> (mask text).
          </p>
          </details>
          {sessionRecordEntitled ? (
            <div className="row gap-3 center">
              <SessionRecordToggle enabled={ws.sessionRecordEnabled} disabled={!isAdmin} />
              <span className="text-sm">
                {ws.sessionRecordEnabled
                  ? "On"
                  : "Off"}
              </span>
            </div>
          ) : cloud ? (
            <UpgradeNotice feature="session_record" isAdmin={isAdmin} />
          ) : (
            <p className="text-xs muted" style={{ margin: 0, lineHeight: 1.55 }}>
              Session record is available on Crumb Cloud&apos;s Growth plan. Self-hosted Crumb doesn&apos;t include it.
            </p>
          )}
          {!isAdmin && sessionRecordEntitled && (
            <p className="text-xs muted" style={{ margin: 0 }}>Only workspace admins can change this setting.</p>
          )}
        </div>
      </Card>
      </section>
      )}

      {view === "tools" && (<>
      <section id="grp-ship" className="int-group" aria-labelledby="g-ship">
        <h2 id="g-ship" className="int-group-title">Ship</h2>
      {/* ─── Linear ─────────────────────────────────────────── */}
      <Card id="linear">
        <CardHead
          title="Linear"
          after={
            connectionPill(linearInstalled, linearCanInstall, !integrationsEntitled)
          }
        />
        <div className="card-body col gap-3">
          {linearBanner && <Banner kind={linearBanner.kind} text={linearBanner.text} />}

          {linearInstalled ? (
            <>
              <p className="text-sm note">
                Connected to <strong style={{ fontWeight: 500 }}>{ws.linearTeamName ?? "Linear"}</strong>
                {ws.linearInstalledAt && (
                  <> since {formatDate(ws.linearInstalledAt)}</>
                )}.
              </p>
              {!integrationsEntitled && <PausedNote>threads can&apos;t create Linear issues</PausedNote>}
              {/* Cloud's Linear app carries the webhook; self-host adds its own,
                  which only an admin (who runs the server) can. */}
              {!cloud && isAdmin && (
                <details style={{ borderTop: "var(--border)", paddingTop: 10 }}>
                  <summary className="text-xs" style={{ cursor: "pointer", color: "var(--ink)" }}>
                    Status sync needs a webhook in Linear
                  </summary>
                  <div className="col gap-2" style={{ marginTop: 10 }}>
                    <p className="text-xs muted" style={{ margin: 0, lineHeight: 1.55 }}>
                      Linear can&apos;t register webhooks automatically. In Linear, open Settings → API → Webhooks, add the URL below, subscribe to Issue events, and sign it with your <span className="mono">LINEAR_WEBHOOK_SECRET</span>. Until then, tickets are created but engineering status won&apos;t sync back.
                    </p>
                    <div className="col gap-1">
                      <span className="eyebrow">Webhook URL</span>
                      <div className="code" style={{ wordBreak: "break-all" }}>{`${origin ?? "https://your-dashboard.example.com"}/api/integrations/linear/webhook`}</div>
                    </div>
                  </div>
                </details>
              )}
              {isAdmin
                ? (
                  <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
                    {integrationsEntitled && <TrackerDefaultPicker provider="linear" current={ws.linearTeamId} />}
                    <DisconnectLinearButton teamName={ws.linearTeamName} />
                  </div>
                )
                : <p className="text-xs muted" style={{ margin: 0 }}>Only workspace admins can disconnect.</p>}
            </>
          ) : (
            <>
              {notice("linear")}
              <ConnectNote name="Linear" provider="linear" canInstall={linearCanInstall} isAdmin={isAdmin} cloud={cloud} origin={origin} />
              <div className="row gap-2">
                {isAdmin && linearCanInstall && integrationsEntitled
                  ? <ConnectLinearButton />
                  : null}
              </div>
            </>
          )}
        </div>
      </Card>
      {/* ─── Jira ───────────────────────────────────────────── */}
      <Card id="jira">
        <CardHead
          title="Jira"
          after={
            connectionPill(jiraInstalled, jiraCanInstall, !integrationsEntitled)
          }
        />
        <div className="card-body col gap-3">
          {jiraBanner && <Banner kind={jiraBanner.kind} text={jiraBanner.text} />}

          {jiraInstalled && !ws.jiraCloudId ? (
            // No site yet: the login reaches several, or lost the one it had.
            <>
              <p className="text-sm note">
                Choose the Jira site this workspace creates tickets in. Until then, tickets can&apos;t go to Jira.
              </p>
              {!integrationsEntitled && <PausedNote>a site can&apos;t be chosen and threads can&apos;t create Jira issues</PausedNote>}
              {isAdmin
                ? (
                  <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
                    {integrationsEntitled && <JiraSitePicker />}
                    <DisconnectJiraButton siteUrl={null} />
                  </div>
                )
                : <p className="text-xs muted" style={{ margin: 0 }}>A workspace admin needs to choose the site.</p>}
            </>
          ) : jiraInstalled ? (
            <>
              <p className="text-sm note">
                Connected to <strong style={{ fontWeight: 500 }}>{ws.jiraSiteUrl ? ws.jiraSiteUrl.replace(/^https?:\/\//, "") : "Jira"}</strong>
                {ws.jiraInstalledAt && (
                  <> since {formatDate(ws.jiraInstalledAt)}</>
                )}
                {ws.jiraDefaultProjectKey && (
                  <> · default project <span className="mono">{ws.jiraDefaultProjectKey}</span></>
                )}.
              </p>
              {!integrationsEntitled && <PausedNote>threads can&apos;t create Jira issues</PausedNote>}
              {/* Its remedy (reconnect) and its "still works" need the plan. */}
              {cloud && !jiraStatusSync && integrationsEntitled && (
                <p className="text-xs note" style={{ color: "var(--err-text)" }}>
                  Status sync isn&apos;t set up, so linked tickets won&apos;t update here. Reconnect Jira to try again; creating tickets still works.
                </p>
              )}
              {!cloud && isAdmin && (
                <details style={{ borderTop: "var(--border)", paddingTop: 10 }}>
                  <summary className="text-xs" style={{ cursor: "pointer", color: "var(--ink)" }}>
                    Status sync needs a webhook in Jira
                  </summary>
                  <div className="col gap-2" style={{ marginTop: 10 }}>
                    <p className="text-xs muted" style={{ margin: 0, lineHeight: 1.55 }}>
                      In Jira, open Settings → System → WebHooks, create a webhook with the URL below for issue updated events, and set its secret to your <span className="mono">JIRA_WEBHOOK_SECRET</span>. Until then, tickets are created but engineering status won&apos;t sync back.
                    </p>
                    <div className="col gap-1">
                      <span className="eyebrow">Webhook URL</span>
                      <div className="code" style={{ wordBreak: "break-all" }}>{`${origin ?? "https://your-dashboard.example.com"}/api/integrations/jira/webhook`}</div>
                    </div>
                  </div>
                </details>
              )}
              {isAdmin
                ? (
                  <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
                    {integrationsEntitled && <TrackerDefaultPicker provider="jira" current={ws.jiraDefaultProjectKey} />}
                    {cloud && !jiraStatusSync && jiraCanInstall && integrationsEntitled && <ConnectJiraButton reconnect />}
                    <DisconnectJiraButton siteUrl={ws.jiraSiteUrl} />
                  </div>
                )
                : <p className="text-xs muted" style={{ margin: 0 }}>Only workspace admins can disconnect.</p>}
            </>
          ) : (
            <>
              {notice("jira")}
              <p className="text-sm muted note">
                Jira Cloud only.
              </p>
              <ConnectNote name="Jira" provider="jira" canInstall={jiraCanInstall} isAdmin={isAdmin} cloud={cloud} origin={origin} />
              <div className="row gap-2">
                {isAdmin && jiraCanInstall && integrationsEntitled
                  ? <ConnectJiraButton />
                  : null}
              </div>
            </>
          )}
        </div>
      </Card>
      {/* ─── Two-way sync (Crumb → Linear / Jira) ────────────── */}
      {isAdmin && integrationsEntitled && (linearInstalled || (jiraInstalled && !!ws.jiraCloudId)) && (
        <div id="two-way-sync"><TwoWaySync linear={linearInstalled} jira={jiraInstalled && !!ws.jiraCloudId} config={resolveSyncConfig(ws.ticketSync)} /></div>
      )}
      {/* ─── GitHub ─────────────────────────────────────────── */}
      <Card id="github">
        <CardHead
          title="GitHub"
          after={
            connectionPill(githubInstalled, githubCanInstall, !integrationsEntitled)
          }
        />
        <div className="card-body col gap-3">
          {githubBanner && <Banner kind={githubBanner.kind} text={githubBanner.text} />}

          {githubInstalled ? (
            <>
              <p className="text-sm note">
                Installed on <strong style={{ fontWeight: 500 }}>{ws.githubAppInstallAccount ?? "GitHub"}</strong>
                {ws.githubInstalledAt && (
                  <> since {formatDate(ws.githubInstalledAt)}</>
                )}
                {ws.githubDefaultRepo && (
                  <> · default repo <span className="mono">{ws.githubDefaultRepo}</span></>
                )}.
              </p>
              {!integrationsEntitled && <PausedNote>threads can&apos;t create GitHub issues</PausedNote>}
              <p className="text-xs muted note">
                {ws.githubDefaultRepo
                  ? "New issues start in this repo."
                  : "Choose a default repository."}
              </p>
              {isAdmin
                ? (
                  <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
                    {integrationsEntitled && <TrackerDefaultPicker provider="github" current={ws.githubDefaultRepo} />}
                    <DisconnectGithubButton account={ws.githubAppInstallAccount} />
                  </div>
                )
                : <p className="text-xs muted" style={{ margin: 0 }}>Only workspace admins can disconnect.</p>}
              {isAdmin && ws.githubDefaultRepo && fixAvailable(ws) && (
                <>
                  <FixSetup repo={ws.githubDefaultRepo} />
                  <FixAuto key={ws.githubDefaultRepo} repo={ws.githubDefaultRepo} mode={readFixAuto(ws.fix, ws.githubDefaultRepo).mode} testUrl={readFixAuto(ws.fix, ws.githubDefaultRepo).testUrl} />
                </>
              )}
            </>
          ) : (
            <>
              {notice("github")}
              <ConnectNote name="GitHub" provider="github" canInstall={githubCanInstall} isAdmin={isAdmin} cloud={cloud} origin={origin} />
              <div className="row gap-2">
                {isAdmin && githubCanInstall && integrationsEntitled
                  ? <ConnectGithubButton />
                  : null}
              </div>
            </>
          )}
        </div>
      </Card>
      {/* ─── Azure DevOps (work items; status read every 15 minutes) ─── */}
      <Card id="azure-devops">
        <CardHead title="Azure DevOps" after={ado?.brokenAt ? <Pill variant="muted">Reconnect</Pill> : connectionPill(!!ado, true, !integrationsEntitled)} />
        <div className="card-body col gap-3">
          {ado && !ado.brokenAt ? (
            <>
              <p className="text-sm note">
                Connected to <strong style={{ fontWeight: 500 }}>{ado.org}</strong> · new tickets are <span className="mono">{ado.type}</span> in <span className="mono">{ado.project}</span>. {linkedLine(trackerLinks.azure_devops)}
              </p>
              {!integrationsEntitled && <PausedNote>threads can&apos;t create work items</PausedNote>}
              {isAdmin
                ? (
                  <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
                    {integrationsEntitled && <TrackerDefaultPicker provider="azure_devops" current={ado.project} />}
                    <DisconnectTrackerButton kind="azure_devops" />
                  </div>
                )
                : <p className="text-xs muted" style={{ margin: 0 }}>Only workspace admins can disconnect.</p>}
            </>
          ) : (
            <>
              {ado?.brokenAt
                ? <p className="text-sm note" style={{ color: "var(--err-text)" }}>Azure DevOps stopped accepting the token for {ado.org}. Paste a new one.</p>
                : <p className="text-sm muted note">Create and link work items. Status comes back every 15 minutes.</p>}
              {isAdmin && integrationsEntitled
                ? <AzureDevopsConnectForm />
                : !isAdmin ? <p className="text-xs muted note">Ask a workspace admin to connect Azure DevOps.</p> : null}
            </>
          )}
        </div>
      </Card>
      {/* ─── ServiceNow (records; status read every 15 minutes) ─── */}
      <Card id="servicenow">
        <CardHead title="ServiceNow" after={sn?.brokenAt ? <Pill variant="muted">Reconnect</Pill> : connectionPill(!!sn, true, !integrationsEntitled)} />
        <div className="card-body col gap-3">
          {sn && !sn.brokenAt ? (
            <>
              <p className="text-sm note">
                Connected to <strong style={{ fontWeight: 500 }}>{sn.instance}</strong> as <span className="mono">{sn.user}</span> · new tickets go to {SN_TABLES.find(t => t.id === sn.table)?.label ?? <span className="mono">{sn.table}</span>}. {linkedLine(trackerLinks.servicenow)}
              </p>
              {!integrationsEntitled && <PausedNote>threads can&apos;t create ServiceNow records</PausedNote>}
              {isAdmin
                ? (
                  <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
                    {integrationsEntitled && <TrackerDefaultPicker provider="servicenow" current={sn.table} />}
                    <DisconnectTrackerButton kind="servicenow" />
                  </div>
                )
                : <p className="text-xs muted" style={{ margin: 0 }}>Only workspace admins can disconnect.</p>}
              {isAdmin && integrationsEntitled && (
                <ServicenowCases on={!!sn.csm?.on} query={sn.csm?.query ?? ""} filed={sn.csm?.filed ?? 0} lastAt={sn.csm?.lastAt ?? null} />
              )}
            </>
          ) : (
            <>
              {sn?.brokenAt
                ? <p className="text-sm note" style={{ color: "var(--err-text)" }}>ServiceNow stopped accepting the password for {sn.instance}. Connect again.</p>
                : <p className="text-sm muted note">Create and link enhancements, stories, incidents or cases. Status comes back every 15 minutes. Customer cases can also come in as feedback.</p>}
              {isAdmin && integrationsEntitled
                ? <ServicenowConnectForm />
                : !isAdmin ? <p className="text-xs muted note">Ask a workspace admin to connect ServiceNow.</p> : null}
            </>
          )}
        </div>
      </Card>
      </section>

      <section id="grp-revenue" className="int-group" aria-labelledby="g-revenue">
        <h2 id="g-revenue" className="int-group-title">Revenue</h2>
      {/* ─── Salesforce (CRM: accounts + ARR) ───────────────── */}
      <Card id="salesforce">
        <CardHead
          title="Salesforce"
          after={
            connectionPill(salesforceInstalled, salesforceCanInstall, !integrationsEntitled)
          }
        />
        <div className="card-body col gap-3">
          {salesforceBanner && <Banner kind={salesforceBanner.kind} text={salesforceBanner.text} />}

          {salesforceInstalled ? (
            <>
              <p className="text-sm note">
                Connected{ws.salesforceInstanceUrl ? <> to <span className="mono">{ws.salesforceInstanceUrl.replace(/^https?:\/\//, "")}</span></> : ""}
                {ws.salesforceInstalledAt && (
                  <> since {formatDate(ws.salesforceInstalledAt)}</>
                )}.{" "}
                {crmStats["salesforce"] ? <>{crmStats["salesforce"].count} accounts synced{fmtSync(crmStats["salesforce"].lastSync) ? <> · last {fmtSync(crmStats["salesforce"].lastSync)}</> : null}.</> : "Run a sync to pull accounts."}
              </p>
              <p className="text-xs muted note">
                {salesforceArrField
                  ? <>ARR from <span className="mono">{salesforceArrField}</span>. Manual ARR is never overwritten.</>
                  : <>Pick the field that holds what each account pays you to sync ARR.</>}
              </p>
              <div className="row gap-3 center" style={{ flexWrap: "wrap" }}>
                <SyncCrmButton provider="salesforce" />
                {isAdmin && integrationsEntitled && <CrmArrFieldPicker provider="salesforce" current={salesforceArrField} />}
                {isAdmin
                  ? <DisconnectSalesforceButton />
                  : <span className="text-xs muted">Only workspace admins can disconnect.</span>}
              </div>
              {salesforceTwoWay && integrationsEntitled && (
                <SalesforceTwoWay
                  config={resolveCrmSync(ws.crmSync)}
                  counts={salesforceTwoWay.counts}
                  accountFields={salesforceTwoWay.accountFields}
                  packageFound={salesforceTwoWay.packageFound}
                  isAdmin={isAdmin}
                  money={showArr ? formatArr(salesforceTwoWay.counts.openPipelineCents, "", "$0") : HIDDEN_ARR}
                />
              )}
            </>
          ) : (
            <>
              {notice("salesforce")}
              <p className="text-sm muted note">
                Two-way. Brings in accounts, ARR, contacts, opportunities and renewals, and sends request status back.
              </p>
              <ConnectNote name="Salesforce" provider="salesforce" canInstall={salesforceCanInstall} isAdmin={isAdmin} cloud={cloud} origin={origin} />
              {cloud && salesforceCanInstall && (
                <p className="text-sm muted note">
                  First <a href={SALESFORCE_PACKAGE_INSTALL_URL} target="_blank" rel="noopener noreferrer">install Crumb in Salesforce</a>, then connect.
                </p>
              )}
              <div className="row gap-2">
                {isAdmin && salesforceCanInstall && integrationsEntitled ? <ConnectSalesforceButton /> : null}
              </div>
            </>
          )}
        </div>
      </Card>
      {/* ─── HubSpot (CRM: accounts + ARR) ──────────────────── */}
      <Card id="hubspot">
        <CardHead
          title="HubSpot"
          after={
            connectionPill(hubspotInstalled, hubspotCanInstall, !integrationsEntitled)
          }
        />
        <div className="card-body col gap-3">
          {hubspotBanner && <Banner kind={hubspotBanner.kind} text={hubspotBanner.text} />}

          {hubspotInstalled ? (
            <>
              <p className="text-sm note">
                Connected{ws.hubspotPortalId ? <> to portal <span className="mono">{ws.hubspotPortalId}</span></> : ""}
                {ws.hubspotInstalledAt && (
                  <> since {formatDate(ws.hubspotInstalledAt)}</>
                )}.{" "}
                {crmStats["hubspot"] ? <>{crmStats["hubspot"].count} accounts synced{fmtSync(crmStats["hubspot"].lastSync) ? <> · last {fmtSync(crmStats["hubspot"].lastSync)}</> : null}.</> : "Run a sync to pull accounts."}
              </p>
              <p className="text-xs muted note">
                {hubspotArrField
                  ? <>ARR from <span className="mono">{hubspotArrField}</span>. Manual ARR is never overwritten.</>
                  : <>Pick the property that holds what each company pays you to sync ARR.</>}
              </p>
              <div className="row gap-3 center" style={{ flexWrap: "wrap" }}>
                <SyncCrmButton provider="hubspot" />
                {isAdmin && integrationsEntitled && <CrmArrFieldPicker provider="hubspot" current={hubspotArrField} />}
                {isAdmin
                  ? <DisconnectHubspotButton />
                  : <span className="text-xs muted">Only workspace admins can disconnect.</span>}
              </div>
            </>
          ) : (
            <>
              {notice("hubspot")}
              <p className="text-sm muted note">
                Read-only. Syncs companies and ARR into Accounts.
              </p>
              <ConnectNote name="HubSpot" provider="hubspot" canInstall={hubspotCanInstall} isAdmin={isAdmin} cloud={cloud} origin={origin} />
              <div className="row gap-2">
                {isAdmin && hubspotCanInstall && integrationsEntitled ? <ConnectHubspotButton /> : null}
              </div>
            </>
          )}
        </div>
      </Card>
      {/* ─── Stripe (billing: ARR from active subscriptions) ──── */}
      <Card id="stripe">
        <CardHead title="Stripe" after={connectionPill(!!stripe, true, !integrationsEntitled)} />
        <div className="card-body col gap-3">
          {stripe ? (
            <>
              <p className="text-sm note">
                Connected with a {stripeKeyLabel}.{" "}
                {stripe.customers > 0
                  ? <>{stripe.customers} paying {stripe.customers === 1 ? "customer" : "customers"}, {stripe.matched} matched to accounts{showArr ? <> · {formatArr(stripe.matchedCents, " ARR")}</> : null}.</>
                  : ws.billingStripeSyncedAt ? "No active subscriptions yet." : "First sync running."}
                {ws.billingStripeSyncedAt && <> Last synced {fmtSync(ws.billingStripeSyncedAt)}.</>}
              </p>
              <div className="row gap-3 center" style={{ flexWrap: "wrap" }}>
                {(isAdmin || user.role === "pm") && <StripeSyncButton />}
                {isAdmin
                  ? <DisconnectStripeButton />
                  : <span className="text-xs muted">Only workspace admins can disconnect.</span>}
              </div>
              <StripeUnmatched
                customers={stripe.unmatched.map((c) => ({ id: c.id, name: c.name, email: c.email, arr: showArr ? formatArr(c.arrCents, "", "$0") : HIDDEN_ARR }))}
                accounts={stripe.accounts}
                canEdit={(isAdmin || user.role === "pm") && integrationsEntitled}
              />
            </>
          ) : (
            <>
              <p className="text-sm muted note">Read-only. Fills ARR from active subscriptions.</p>
              {isAdmin && integrationsEntitled
                ? <StripeConnectForm />
                : !isAdmin ? <p className="text-xs muted note">Ask a workspace admin to connect Stripe.</p> : null}
            </>
          )}
        </div>
      </Card>
      {/* ─── Gainsight (health, renewal, risk; Timeline write) ── */}
      <Card id="gainsight">
        <CardHead title="Gainsight" after={gs?.brokenAt ? <Pill variant="muted">Reconnect</Pill> : connectionPill(!!gs, true, !integrationsEntitled)} />
        <div className="card-body col gap-3">
          {gs && !gs.brokenAt ? (
            <>
              <p className="text-sm note">
                Connected to <strong style={{ fontWeight: 500 }}>{gs.baseUrl.replace(/^https:\/\//, "")}</strong>.{" "}
                {gs.syncedAt ? <>{gs.matched ?? 0} accounts matched · last {fmtSync(new Date(gs.syncedAt))}.</> : "Syncs every hour."}
              </p>
              <p className="text-xs muted note">
                Reads <span className="mono">{gs.healthField}</span>, <span className="mono">{gs.renewalField}</span> and <span className="mono">{gs.riskField}</span>.{" "}
                {gs.activityType ? <>Status changes post to Timeline as <b>{gs.activityType}</b>.</> : "No Timeline entries."}
              </p>
              {!integrationsEntitled && <PausedNote>Gainsight doesn&apos;t sync</PausedNote>}
              {isAdmin
                ? <GainsightActions />
                : <p className="text-xs muted" style={{ margin: 0 }}>Only workspace admins can disconnect.</p>}
            </>
          ) : (
            <>
              {gs?.brokenAt
                ? <p className="text-sm note" style={{ color: "var(--err-text)" }}>Gainsight stopped accepting the access key. Connect again.</p>
                : <p className="text-sm muted note">Health, renewal and risk on each account. Status changes go to the company Timeline.</p>}
              {isAdmin && integrationsEntitled
                ? <GainsightConnectForm defaults={gs ? { healthField: gs.healthField, renewalField: gs.renewalField, riskField: gs.riskField } : GS_DEFAULT_FIELDS} />
                : !isAdmin ? <p className="text-xs muted note">Ask a workspace admin to connect Gainsight.</p> : null}
            </>
          )}
        </div>
      </Card>
      </section>

      <section id="grp-usage" className="int-group" aria-labelledby="g-usage">
        <h2 id="g-usage" className="int-group-title">Usage</h2>
      {/* ─── Product analytics (cohorts to filter requests by) ─── */}
      <Card id="product-analytics">
        <CardHead title="Product analytics" after={connectionPill(analytics.length > 0, true, !integrationsEntitled)} />
        <div className="card-body col gap-4">
          {analytics.length === 0 && <p className="text-sm muted note">Read-only. Filter requests by PostHog or Amplitude cohorts.</p>}
          {analytics.map((a) => <AnalyticsConnection key={a.provider} v={a} canEdit={isAdmin && integrationsEntitled} />)}
          {isAdmin && integrationsEntitled
            ? <AnalyticsConnectForm taken={analytics.map((a) => a.provider)} />
            : !isAdmin && analytics.length === 0 ? <p className="text-xs muted note">Ask a workspace admin to connect a tool.</p> : null}
        </div>
      </Card>
      </section>

      <section id="grp-alerts" className="int-group" aria-labelledby="g-alerts">
        <h2 id="g-alerts" className="int-group-title">Alerts</h2>
      {/* ─── MS Teams (channel notifications) ───────────────── */}
      <Card id="teams">
        <CardHead
          title="Microsoft Teams"
          after={teamsConnected ? <Pill ring ringFill>Connected</Pill> : <Pill>Not connected</Pill>}
        />
        <div className="card-body col gap-3">
          <p className="text-sm muted note">
            In Teams, add a <strong style={{ fontWeight: 500 }}>Workflows</strong> → "When a Teams webhook request is received" flow and paste its URL here.
          </p>
          {teamsConnected ? (
            <>
              <p className="text-sm" style={{ margin: 0 }}>
                Connected{ws.teamsConnectedAt && <> since {formatDate(ws.teamsConnectedAt)}</>}.
              </p>
              {isAdmin
                ? <TeamsConnectedActions />
                : <span className="text-xs muted">Only workspace admins can change this.</span>}
            </>
          ) : isAdmin ? (
            <ConnectTeamsForm />
          ) : (
            <span className="text-xs muted">Only workspace admins can connect Teams.</span>
          )}
        </div>
      </Card>
      </section>
      </>)}
    </>
  );
}

// The Salesforce card's two-way numbers: what the last syncs brought in and
// how many requests went back.
async function loadSalesforceTwoWay(workspaceId: string): Promise<{
  counts: SalesforceCounts;
  accountFields: Array<{ id: string; label: string }>;
  packageFound: boolean | null;
}> {
  const [row] = (await db.execute(sql`
    SELECT
      (SELECT COUNT(*)::int FROM account_users WHERE workspace_id = ${workspaceId} AND external_crm_id IS NOT NULL) AS contacts,
      (SELECT COUNT(*)::int FROM crm_opportunities WHERE workspace_id = ${workspaceId} AND provider = 'salesforce') AS opportunities,
      (SELECT COALESCE(SUM(amount_cents), 0)::bigint FROM crm_opportunities WHERE workspace_id = ${workspaceId} AND provider = 'salesforce' AND stage_kind = 'open') AS open_pipeline,
      (SELECT COUNT(*)::int FROM accounts WHERE workspace_id = ${workspaceId} AND renewal_date IS NOT NULL) AS renewals,
      (SELECT COUNT(*)::int FROM accounts WHERE workspace_id = ${workspaceId} AND parent_account_id IS NOT NULL) AS parents,
      (SELECT COUNT(*)::int FROM crm_writebacks WHERE workspace_id = ${workspaceId} AND provider = 'salesforce') AS written
  `)) as unknown as Array<Record<string, number | string>>;
  const wb = crmSyncState(workspaceId, "salesforce").last?.twoWay?.writeBack;
  return {
    counts: {
      contacts: Number(row?.contacts ?? 0),
      opportunities: Number(row?.opportunities ?? 0),
      openPipelineCents: Number(row?.open_pipeline ?? 0),
      renewals: Number(row?.renewals ?? 0),
      parents: Number(row?.parents ?? 0),
      written: Number(row?.written ?? 0),
    },
    accountFields: (await listFields(workspaceId, "account")).map(f => ({ id: f.id, label: f.label })),
    packageFound: wb === "ok" ? true : wb === "no_package" ? false : null,
  };
}

// The Stripe card's numbers: paying customers, how many Crumb placed, their
// ARR, and the ones it couldn't place (largest first).
async function stripeCardData(workspaceId: string) {
  const where = and(eq(billingCustomers.workspaceId, workspaceId), eq(billingCustomers.provider, "stripe"), sql`${billingCustomers.arrCents} > 0`);
  const [totals] = await db
    .select({
      customers: sql<number>`COUNT(*)::int`,
      matched: sql<number>`COUNT(${billingCustomers.accountId})::int`,
      matchedCents: sql<string>`COALESCE(SUM(${billingCustomers.arrCents}) FILTER (WHERE ${billingCustomers.accountId} IS NOT NULL), 0)`,
    })
    .from(billingCustomers)
    .where(where);
  const unmatched = await db
    .select({ id: billingCustomers.id, name: billingCustomers.name, email: billingCustomers.email, arrCents: billingCustomers.arrCents })
    .from(billingCustomers)
    .where(and(where, sql`${billingCustomers.accountId} IS NULL`, eq(billingCustomers.ignored, false)))
    .orderBy(sql`${billingCustomers.arrCents} DESC`)
    .limit(50);
  const accountRows = unmatched.length
    ? await db.select({ id: accounts.id, name: accounts.name }).from(accounts).where(eq(accounts.workspaceId, workspaceId)).orderBy(accounts.name)
    : [];
  return {
    customers: totals?.customers ?? 0,
    matched: totals?.matched ?? 0,
    matchedCents: Number(totals?.matchedCents ?? 0),
    unmatched: unmatched.map((u) => ({ ...u, arrCents: Number(u.arrCents) })),
    accounts: accountRows,
  };
}
