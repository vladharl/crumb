import "server-only";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { analyticsConnections, apiKeys, billingCustomers, cohorts, db, oauthClients, signalSources, webhookDeliveries, webhookEndpoints, workspaces, workspaceUsers, type Workspace } from "@crumb/db";
import { revokeApiKey } from "@/app/(app)/settings/api-keys/actions";
import { disconnectApp, removeApp } from "@/app/(app)/settings/api-keys/oauth-actions";
import { removePushKey } from "@/app/(app)/settings/install/push-actions";
import {
  disconnectGithub, disconnectHubspot, disconnectJira, disconnectLinear, disconnectSalesforce, disconnectSlack, disconnectTeams, listCrmArrFields, listJiraSites, setCrmArrField, setJiraSite, setSessionRecordEnabled, syncCrmNow, testTeamsWebhook,
} from "@/app/(app)/settings/integrations/actions";
import { disconnectAnalytics, setCohortSelected, syncCohortsNow } from "@/app/(app)/settings/integrations/cohort-actions";
import { disconnectDiscord, listDiscordChannels, saveDiscord } from "@/app/(app)/settings/integrations/discord-actions";
import { disconnectFeedbackSource, listFeedbackConnections, syncFeedbackNow } from "@/app/(app)/settings/integrations/FeedbackConnectorsActions";
import { saveGithubIngest } from "@/app/(app)/settings/integrations/github-ingest-actions";
import { listGithubRepos, saveGithubRepos } from "@/app/(app)/settings/integrations/github-repo-actions";
import { listSalesforceAccountFields, saveSalesforceSync } from "@/app/(app)/settings/integrations/salesforce-actions";
import { disconnectStripe, ignoreStripeCustomer, linkStripeCustomer, syncStripeNow } from "@/app/(app)/settings/integrations/stripe-actions";
import { disconnectGainsight, syncGainsightNow } from "@/app/(app)/settings/integrations/success-actions";
import { loadTrackerStates, saveStatusMapping, saveSyncOptions } from "@/app/(app)/settings/integrations/ticket-sync-actions";
import { disconnectTracker, saveServicenowCases } from "@/app/(app)/settings/integrations/tracker-actions";
import { removeSource, saveSource, syncSourceNow, uploadSignals } from "@/app/(app)/settings/signals/actions";
import { SOURCE_FORMS } from "@/app/(app)/settings/signals/forms";
import { deleteWebhook, sendTestWebhook, setWebhookActive, setWebhookEvents } from "@/app/(app)/settings/webhooks/actions";
import { errorMessage } from "@/lib/action-error";
import type { Session } from "@/lib/auth";
import { listFields } from "@/lib/custom-fields-db";
import { hasFeature, integrationsAllowed } from "@/lib/entitlements";
import { MAX_SELECTED, type AnalyticsProvider } from "@/lib/integrations/analytics/types";
import { billingSyncState } from "@/lib/integrations/billing/sync";
import { getCrmAdapter } from "@/lib/integrations/crm";
import { resolveCrmSync } from "@/lib/integrations/crm/config";
import { crmSyncState } from "@/lib/integrations/crm/sync";
import type { CrmProvider } from "@/lib/integrations/crm/types";
import { readDiscord } from "@/lib/integrations/discord-config";
import { isFeedbackProvider } from "@/lib/integrations/feedback";
import { readGithubIngest } from "@/lib/integrations/github-ingest-config";
import { disconnectNotice } from "@/lib/integrations/revoke";
import type { Provider } from "@/lib/integrations/state";
import { listGrants } from "@/lib/oauth";
import { can, may } from "@/lib/permissions";
import { connectedFirebase } from "@/lib/push";
import { EVIDENCE_FIELDS, PUSHED_STATUSES, resolveSyncConfig, type EvidenceField } from "@/lib/ticket-sync-config";
import { describeDelivery, EVENT_TYPES } from "@/lib/webhooks";
import { appTool, bad, ok, text, usd, type Args } from "./app-session";
import { findCustomer } from "./customer-tools";
import { named } from "./views";
import { findTarget } from "./work-tools";

// The tools Crumb is connected to, what each may do, webhooks, and who holds a
// key. An assistant never sees or takes a secret: connecting a tool, making a
// key and making a webhook stay on a page a person opens. For the same reason
// it can't change the address that a stored secret is sent to.

const HUB = "/settings/integrations";

// What each tool is called, and where its card is.
const TOOLS = {
  slack: "Slack", teams: "Microsoft Teams", discord: "Discord", github: "GitHub", linear: "Linear", jira: "Jira", azure_devops: "Azure DevOps", servicenow: "ServiceNow",
  hubspot: "HubSpot", salesforce: "Salesforce", stripe: "Stripe", gainsight: "Gainsight", posthog: "PostHog", amplitude: "Amplitude",
  intercom: "Intercom", zendesk: "Zendesk", freshdesk: "Freshdesk", freshchat: "Freshchat", gong: "Gong", pendo: "Pendo", qualtrics: "Qualtrics", firebase: "Firebase (push notifications)",
} as const;
type Tool = keyof typeof TOOLS;
const ALL = Object.keys(TOOLS) as Tool[];
const ANCHOR: Partial<Record<Tool, string>> = { azure_devops: "azure-devops", posthog: "product-analytics", amplitude: "product-analytics" };
const at = (t: Tool) => (t === "firebase" ? "/settings/install" : `${HUB}#${ANCHOR[t] ?? t}`);
const TOOL = { type: "string", enum: ALL };

const manager = ({ user }: Session) => { if (!may(user, "connections.manage")) bad("Only workspace admins can change connections."); };
const given = (args: Args, k: string) => args[k] !== undefined && args[k] !== null;
const none = (v: unknown) => /^none$/i.test(String(v).trim());

// What the pages say for the codes these actions answer with.
const WORDS: Record<string, string> = {
  not_connected: "That tool isn't connected. connect_tool has the link.", github_not_connected: "GitHub isn't connected. connect_tool has the link.", salesforce_not_connected: "Salesforce isn't connected. connect_tool has the link.",
  linear_not_connected: "Linear isn't connected.", jira_not_connected: "Jira isn't connected.", servicenow_not_connected: "ServiceNow isn't connected, or it needs a new password.",
  sync_running: "A sync is already running.", auth: "The tool refused Crumb's access. A person connects it again on its page.", revoked: "The tool ended Crumb's access. A person connects it again on its page.", salesforce_revoked: "Salesforce ended Crumb's access. A person connects it again on its page.",
  config: "The tool didn't accept the connection's details. A person checks them on its page.", transient: "The tool didn't answer. Crumb tries again by itself.", sync_failed: "The sync didn't finish. Crumb tries again by itself.",
  list_failed: "The tool didn't answer. Try again in a few minutes.", provider_list_failed: "The tool didn't answer. Try again in a few minutes.", site_not_found: "The connected login can't reach that Jira site.", invalid_field: "That isn't a field Crumb can use.",
  too_many: `At most ${MAX_SELECTED} cohorts can be on.`, too_many_repos: "That is too many repositories.", csm_bad_query: "ServiceNow didn't accept that query.", csm_unreachable: "ServiceNow didn't answer.", tracker_rejected: "ServiceNow refused the login. A person connects it again on its page.",
  gs_rejected: "Gainsight refused the key. A person connects it again on its page.", gs_unreachable: "Gainsight didn't answer.", demo_read_only: "The demo is read-only.",
};
const good = <T extends { ok: boolean }>(r: T) => {
  if (r.ok) return ok(r);
  const code = (r as unknown as { error: string }).error;
  return bad(WORDS[code] ?? errorMessage(code));
};

/** Reads the workspace again into the session, because each action builds on the settings the one before it saved. */
async function refresh(s: Session): Promise<Workspace> {
  const [w] = await db.select().from(workspaces).where(eq(workspaces.id, s.workspace.id)).limit(1);
  return Object.assign(s.workspace, w);
}

type State = { connected: boolean; problem?: string | null; last_sync?: Date | null; as?: string | null };

async function states(w: Workspace): Promise<Partial<Record<Tool, State>>> {
  const [feedback, analytics, firebase] = await Promise.all([
    listFeedbackConnections(), db.select().from(analyticsConnections).where(eq(analyticsConnections.workspaceId, w.id)), connectedFirebase(w.id),
  ]);
  const lost = (p: Provider) => disconnectNotice(w, p)?.text ?? null;
  const broken = (c: { brokenAt?: string | Date | null } | null | undefined) => (c?.brokenAt ? "The tool refused Crumb's login. A person connects it again on its page." : null);
  const crm = (p: CrmProvider) => { const l = crmSyncState(w.id, p); return l.running ? { syncing: true } : {}; };
  const discord = readDiscord(w.discord), ado = w.trackers?.azureDevops, sn = w.trackers?.servicenow, gs = w.success?.gainsight;
  const out: Partial<Record<Tool, State>> = {
    slack: { connected: !!w.slackBotToken, as: w.slackTeamName, problem: lost("slack") }, teams: { connected: !!w.teamsWebhookUrl }, discord: { connected: !!discord.guildId, as: discord.guildName, problem: lost("discord") },
    github: { connected: !!w.githubAppInstallId, as: w.githubAppInstallAccount, problem: lost("github") }, linear: { connected: !!w.linearAccessToken, as: w.linearTeamName, problem: lost("linear") },
    jira: { connected: !!w.jiraAccessToken, as: w.jiraSiteUrl, problem: w.jiraAccessToken && !w.jiraCloudId ? "Choose the Jira site with set_ticket_sync." : lost("jira") },
    azure_devops: { connected: !!ado, as: ado?.org, problem: broken(ado) }, servicenow: { connected: !!sn, as: sn?.instance, problem: broken(sn) }, gainsight: { connected: !!gs, as: gs?.baseUrl, last_sync: gs?.syncedAt ? new Date(gs.syncedAt) : null, problem: broken(gs) ?? (gs?.failedAt ? `Gainsight hasn't answered since ${gs.failedAt}. Crumb tries again every hour.` : null) },
    hubspot: { connected: !!w.hubspotAccessToken, problem: lost("hubspot"), ...crm("hubspot") }, salesforce: { connected: !!w.salesforceAccessToken, as: w.salesforceInstanceUrl, problem: lost("salesforce"), ...crm("salesforce") },
    stripe: { connected: !!w.billingStripeKey, last_sync: w.billingStripeSyncedAt, ...(billingSyncState(w.id).lastError ? { problem: "The last sync failed. The card says why." } : {}) },
    firebase: { connected: !!firebase, as: firebase?.projectId, problem: broken(firebase) },
  };
  for (const p of ["posthog", "amplitude"] as const) { const c = analytics.find(a => a.provider === p); out[p] = { connected: !!c, last_sync: c?.lastSyncedAt, problem: c?.error }; }
  for (const p of ["intercom", "zendesk", "freshdesk", "freshchat", "gong", "pendo", "qualtrics"] as const) {
    const c = feedback.find(f => f.provider === p);
    // Zendesk isn't offered: only a workspace that has it hears of it.
    if (c || p !== "zendesk") out[p] = { connected: !!c, last_sync: c?.lastSyncedAt, problem: c?.lastError ? WORDS[c.lastError] ?? "The last sync failed." : null };
  }
  return out;
}

const loadSources = (ws: string) => db.select().from(signalSources).where(eq(signalSources.workspaceId, ws)).orderBy(desc(signalSources.createdAt));
const loadWebhooks = async (ws: string) => (await db.select().from(webhookEndpoints).where(eq(webhookEndpoints.workspaceId, ws)).orderBy(desc(webhookEndpoints.createdAt))).map(e => ({ ...e, name: e.url }));
const loadCohorts = (ws: string, p: Tool) => db.select({ id: cohorts.id, name: cohorts.name, size: cohorts.size, matched: cohorts.matched, selected: cohorts.selected, error: cohorts.error }).from(cohorts)
  .innerJoin(analyticsConnections, eq(analyticsConnections.id, cohorts.connectionId)).where(and(eq(cohorts.workspaceId, ws), eq(analyticsConnections.provider, p))).orderBy(desc(cohorts.selected), asc(cohorts.name));
/** Stripe customers with revenue that no Crumb customer has yet. */
const unmatched = (ws: string) => db.select({ id: billingCustomers.id, name: billingCustomers.name, email: billingCustomers.email, arrCents: billingCustomers.arrCents }).from(billingCustomers)
  .where(and(eq(billingCustomers.workspaceId, ws), eq(billingCustomers.provider, "stripe"), sql`${billingCustomers.arrCents} > 0`, isNull(billingCustomers.accountId), eq(billingCustomers.ignored, false))).orderBy(asc(billingCustomers.name)).limit(200);

/** The connected tool, or a word on how to get it. */
async function connected(s: Session, tool: Tool): Promise<State> {
  const st = (await states(s.workspace))[tool];
  return st?.connected ? st : bad(`${TOOLS[tool]} isn't connected.`);
}

const noHash = (v: string) => v.trim().replace(/^#/, "");
const asRows = (list: Array<{ value: string; label: string }>) => list.map(c => ({ id: c.value, name: noHash(c.label) }));

// What a connected tool's card shows, with the choices its menus load from the tool.
async function details(s: Session, tool: Tool, target: unknown): Promise<Record<string, unknown>> {
  const w = s.workspace;
  switch (tool) {
    case "hubspot": case "salesforce": {
      const list = good(await listCrmArrFields(tool)).fields, sf = tool === "salesforce" ? resolveCrmSync(w.crmSync) : null;
      const fields = sf ? await listFields(w.id, "account") : [];
      const [account, contact] = sf ? [good(await listSalesforceAccountFields("Account")).fields, good(await listSalesforceAccountFields("Contact")).fields] : [[], []];
      const out = (f: { name: string; label: string }) => ({ field: f.name, label: f.label });
      return {
        revenue_field: getCrmAdapter(tool).arrField(w), can_be_revenue: list.map(out),
        ...(sf ? {
          write_back: sf.writeBack, renewal_field: sf.renewalField, contact_language_field: sf.contactLanguageField,
          field_map: fields.map(f => ({ crumb_field: f.label, salesforce_field: sf.fieldMap[f.id] ?? null })), account_fields: account.map(out), contact_fields: contact.map(out),
        } : {}),
      };
    }
    case "linear": case "jira": {
      const c = resolveSyncConfig(w.ticketSync), id = given({ target }, "target") ? (await findTarget(tool, target))! : null, st = id ? good(await loadTrackerStates(tool, id)) : null;
      const word = (v: string | undefined) => st!.states.find(x => x.id === v)?.name ?? null;
      return {
        move_tickets: c.pushStatus, evidence: c.evidence.enabled ? c.evidence.fields : [],
        ...(tool === "jira" ? { site: w.jiraSiteUrl, sites: good(await listJiraSites()).sites.map(x => ({ site: x.name, url: x.url })) } : {}),
        ...(st ? { statuses: Object.fromEntries(PUSHED_STATUSES.map(k => [k, word(st.mapping[k])])), suggested: Object.fromEntries(PUSHED_STATUSES.map(k => [k, word(st.suggested[k])])), can_be: st.states.map(x => x.name) } : { note: "Pass target, a team or project, for its statuses. list_ticket_targets names them." }),
      };
    }
    case "github": {
      const g = readGithubIngest(w.githubIngest), { repos } = good(await listGithubRepos());
      return {
        repositories: w.githubRepos ? w.githubRepos.picked.map(r => r.name) : "all", can_be: repos.map(r => r.name),
        read_from: g.repos, read: g.issues && g.discussions ? "both" : g.issues ? "issues" : "discussions", only_with_label: g.label, write_back: g.writeBack,
      };
    }
    case "discord": {
      const d = readDiscord(w.discord), r = good(await listDiscordChannels()), forums = asRows(r.forums), channels = asRows(r.channels);
      const names = (ids: string[], from: typeof forums) => ids.map(id => from.find(x => x.id === id)?.name ?? id);
      return { forums: names(d.forums, forums), channels: names(d.channels, channels), emoji: d.emoji, can_be_forums: forums, can_be_channels: channels };
    }
    case "servicenow": { const c = w.trackers!.servicenow!.csm; return { read_cases: !!c?.on, case_query: c?.query ?? "", requests_made: c?.filed ?? 0 }; }
    case "stripe": {
      const show = can(s.user.perms!, "arr.view"), rows = may(s.user, "customers.edit") ? await unmatched(w.id) : [];
      return { customers_without_a_match: rows.map(r => ({ stripe_customer: r.id, name: r.name, email: r.email, arr_usd: usd(Number(r.arrCents), show) })) };
    }
    case "posthog": case "amplitude":
      return { cohorts: (await loadCohorts(w.id, tool)).map(({ id, selected, error, ...c }) => ({ cohort_id: id, on: selected, name: c.name, people: c.size, known_here: c.matched, problem: error })) };
    default: return {};
  }
}

export const CONNECTION_READ_TOOLS = [
  appTool({
    name: "list_connections",
    description: "Every tool Crumb can be connected to: whether it is, as whom, the last sync and what is wrong. Also app reviews and public posts, webhooks with their last deliveries, and whether sessions are recorded. get_connection has one tool's settings.",
    async run({ session, link }) {
      const w = session.workspace, manages = may(session.user, "connections.manage");
      const [on, sources, hooks] = await Promise.all([states(w), loadSources(w.id), manages ? loadWebhooks(w.id) : []]);
      const logs = await Promise.all(hooks.map(h => db.select().from(webhookDeliveries).where(eq(webhookDeliveries.endpointId, h.id)).orderBy(desc(webhookDeliveries.createdAt)).limit(5)));
      return {
        can_change: manages, plan_includes_connections: integrationsAllowed(w),
        tools: Object.entries(on).map(([tool, s]) => ({ tool, ...s, link: link(at(tool as Tool)) })),
        review_sources: sources.map(s => ({ source_id: s.id, name: s.name, kind: s.kind, settings: s.config, last_sync: s.lastSyncedAt, problem: s.status === "error" || s.failures > 0 ? s.error ?? "The last sync failed." : null })),
        // A webhook's address can hold a key, so only those who manage them see it.
        webhooks: manages ? hooks.map((h, i) => ({ webhook_id: h.id, url: h.url, on: h.active, events: h.events, failures_in_a_row: h.failureCount, last_deliveries: logs[i]!.map(d => ({ at: d.createdAt, event: d.eventType, ok: d.ok, result: describeDelivery(d) })) })) : null,
        session_recording: hasFeature(w, "session_record") ? w.sessionRecordEnabled : "not in this plan",
        new_webhook: link("/settings/webhooks"),
      };
    },
  }),
  appTool({
    name: "get_connection",
    description: "One connected tool's settings, and what they can be set to, read from the tool itself: the CRM's revenue fields, Salesforce fields, Jira sites, a team's ticket statuses, GitHub repositories, Discord channels, product cohorts, or Stripe customers without a match.",
    input: { properties: { tool: TOOL, target: { type: "string", description: "For linear and jira: the team or project whose statuses you want." } }, required: ["tool"] },
    async run({ session, args, link }) {
      const tool = args.tool as Tool;
      if (tool !== "stripe") manager(session);
      const st = await connected(session, tool);
      return { tool, ...st, ...(await details(session, tool, args.target)), link: link(at(tool)) };
    },
  }),
  appTool({
    name: "list_access",
    description: "Who and what can reach this workspace by key: API keys with what each may do and when it was last used, apps an admin registered, and the AI apps each teammate connected. Never the keys themselves.",
    async run({ session, link }) {
      const ws = session.workspace.id;
      const [keys, apps, grants] = await Promise.all([keysOf(ws), appsOf(ws), listGrants(ws)]);
      return {
        api_keys: keys.map(k => ({ key_id: k.id, name: k.name, starts_with: k.prefix, made_by: k.by, may: k.scopes, last_used: k.lastUsedAt, made: k.createdAt })),
        registered_apps: apps.map(a => ({ app_id: a.id, name: a.name, returns_to: a.redirectUris })),
        connected_apps: grants.map(g => ({ app: g.app, app_id: g.clientId, teammate: g.user, yours: g.userId === session.user.id, may: g.scopes, since: g.since })),
        new_key: link("/settings/api-keys"),
      };
    },
  }),
];

const keysOf = (ws: string) => db.select({ id: apiKeys.id, name: apiKeys.name, prefix: apiKeys.prefix, scopes: apiKeys.scopes, by: workspaceUsers.name, lastUsedAt: apiKeys.lastUsedAt, createdAt: apiKeys.createdAt }).from(apiKeys)
  .innerJoin(workspaceUsers, eq(workspaceUsers.id, apiKeys.createdByWorkspaceUserId)).where(and(eq(apiKeys.workspaceId, ws), isNull(apiKeys.revokedAt), isNull(apiKeys.oauthClientId))).orderBy(desc(apiKeys.createdAt));
const appsOf = (ws: string) => db.select().from(oauthClients).where(and(eq(oauthClients.workspaceId, ws), isNull(oauthClients.revokedAt))).orderBy(desc(oauthClients.createdAt));

const DISCONNECT: Record<Tool, () => Promise<{ ok: boolean; error?: string }>> = {
  slack: disconnectSlack, teams: disconnectTeams, discord: disconnectDiscord, github: disconnectGithub, linear: disconnectLinear, jira: disconnectJira, hubspot: disconnectHubspot, salesforce: disconnectSalesforce, stripe: disconnectStripe, gainsight: disconnectGainsight, firebase: removePushKey,
  azure_devops: () => disconnectTracker("azure_devops"), servicenow: () => disconnectTracker("servicenow"), posthog: () => disconnectAnalytics("posthog"), amplitude: () => disconnectAnalytics("amplitude"),
  ...(Object.fromEntries((["intercom", "zendesk", "freshdesk", "freshchat", "gong", "pendo", "qualtrics"] as const).map(p => [p, () => disconnectFeedbackSource(p)])) as Record<"intercom" | "zendesk" | "freshdesk" | "freshchat" | "gong" | "pendo" | "qualtrics", () => Promise<{ ok: boolean; error?: string }>>),
};
const SYNCS = ALL.filter(t => ["hubspot", "salesforce", "stripe", "gainsight", "posthog", "amplitude"].includes(t) || isFeedbackProvider(t));
const SOURCE = { type: "string", description: "The source's name or id from list_connections." };
const WEBHOOK = { type: "string", description: "The webhook's address or id from list_connections." };
const SF_FIELD = "A Salesforce field's API name from get_connection, or \"none\".";

export const CONNECTION_WRITE_TOOLS = [
  appTool({
    name: "sync_connection",
    writes: true,
    description: "Pull from a connected tool now, or from one source of reviews and posts, instead of waiting for the next run. A CRM or Stripe sync goes on after this answers: list_connections shows when it ended.",
    input: { properties: { tool: { type: "string", enum: SYNCS }, review_source: SOURCE } },
    async run({ session, args }) {
      const tool = args.tool as Tool | undefined;
      if (!tool === !given(args, "review_source")) bad("Pass tool or review_source.");
      if (!tool) {
        const src = named(await loadSources(session.workspace.id), args.review_source, "source");
        return { ok: true, source: src.name, result: good(await syncSourceNow(src.id)).message };
      }
      await connected(session, tool);
      if (tool === "hubspot" || tool === "salesforce") good(await syncCrmNow(tool));
      else if (tool === "stripe") good(await syncStripeNow());
      else if (tool === "gainsight") return { ok: true, tool, customers_matched: good(await syncGainsightNow()).matched };
      else if (tool === "posthog" || tool === "amplitude") { good(await syncCohortsNow(tool)); return { ok: true, tool, result: "Synced." }; }
      else return { ok: true, tool, result: good(await syncFeedbackNow(tool)).message };
      return { ok: true, tool, result: "Started." };
    },
  }),
  appTool({
    name: "match_stripe_customer",
    writes: true,
    description: "Say which customer a Stripe customer without a match is, so its revenue counts there, make a new customer from it, or take it off the list. get_connection with tool stripe lists them.",
    input: { properties: { stripe_customer: { type: "string", description: "The stripe_customer id, or its name." }, customer: { type: "string", description: "The customer's name or id." }, make_new: { type: "boolean" }, ignore: { type: "boolean" } }, required: ["stripe_customer"] },
    async run({ session, args }) {
      if (!may(session.user, "customers.edit")) bad("Your role can't change customers.");
      if ([given(args, "customer"), args.make_new === true, args.ignore === true].filter(Boolean).length !== 1) bad("Pass one of customer, make_new or ignore.");
      const c = named((await unmatched(session.workspace.id)).map(r => ({ ...r, name: r.name ?? r.email ?? r.id })), args.stripe_customer, "Stripe customer");
      if (args.ignore) { good(await ignoreStripeCustomer(c.id)); return { ok: true, ignored: c.name }; }
      const to = args.make_new ? null : await findCustomer(session, args.customer);
      good(await linkStripeCustomer(c.id, to?.id ?? "new"));
      return { ok: true, stripe_customer: c.name, customer: to?.name ?? c.name, made: !to };
    },
  }),
  appTool({
    name: "import_reviews",
    writes: true,
    description: "Add up to 1,000 app reviews, survey answers or posts to Reviews and posts, where Crumb groups them by topic. They don't become requests, and nobody is emailed. With an id, or the same text and date, adding one again makes no second one.",
    input: {
      properties: {
        reviews: {
          type: "array", maxItems: 1000,
          items: {
            type: "object", required: ["text"],
            properties: {
              text: { type: "string" }, id: { type: "string", description: "Its id where it comes from." }, title: { type: "string" }, date: { type: "string", description: "Like 2026-12-25." }, rating: { type: "number", description: "1 to 5." },
              author: { type: "string" }, url: { type: "string" }, platform: { type: "string", enum: ["ios", "android", "web", "other"] }, app_version: { type: "string" }, language: { type: "string" }, country: { type: "string" }, customer: { type: "string", description: "A customer's exact name." },
            },
          },
        },
      },
      required: ["reviews"],
    },
    async run({ args }) {
      const rows = args.reviews as Args[];
      if (!rows.length) bad("reviews is empty.");
      // Without a date the time of the upload would name it, and a second upload would add it twice.
      const noName = rows.findIndex(r => !text(r.id) && !text(r.date));
      if (noName >= 0) bad(`reviews, entry ${noName + 1}: give an id or a date, so it isn't added twice.`);
      return { ok: true, result: good(await uploadSignals(JSON.stringify(rows.map(({ customer, ...r }) => (customer ? { ...r, account: customer } : r))))).message };
    },
  }),
  appTool({
    name: "disconnect_tool",
    writes: true,
    settings: true,
    description: "Disconnect a tool. Nothing syncs with it from then on, its settings go, and a person has to sign in or paste the key again to bring it back. What it brought in stays. Ask the person first. Admins only.",
    input: { properties: { tool: TOOL }, required: ["tool"] },
    async run({ session, args, link }) {
      manager(session);
      const tool = args.tool as Tool;
      await connected(session, tool);
      good(await DISCONNECT[tool]());
      return { ok: true, disconnected: TOOLS[tool], connect_again: link(at(tool)) };
    },
  }),
  appTool({
    name: "set_crm_revenue_field",
    writes: true,
    settings: true,
    description: "Choose which HubSpot or Salesforce field customers' yearly revenue comes from, and sync with it. Amounts somebody typed in Crumb stay. Admins only.",
    input: { properties: { tool: { type: "string", enum: ["hubspot", "salesforce"] }, field: { type: "string", description: "A field from can_be_revenue in get_connection." } }, required: ["tool", "field"] },
    async run({ session, args }) {
      manager(session);
      const tool = args.tool as CrmProvider;
      await connected(session, tool);
      const f = named(good(await listCrmArrFields(tool)).fields.map(x => ({ id: x.name.toLowerCase(), name: x.label, api: x.name })), args.field, "field");
      good(await setCrmArrField(tool, f.api));
      return { ok: true, revenue_field: f.api, label: f.name, sync: "Started." };
    },
  }),
  appTool({
    name: "set_salesforce_sync",
    writes: true,
    settings: true,
    description: "Change what goes between Crumb and Salesforce: whether requests are written there, the renewal date and contact language fields, and which Salesforce field fills a Crumb custom field (one a call). What you leave out stays. Admins only.",
    input: { properties: { write_back: { type: "boolean" }, renewal_field: { type: "string", description: SF_FIELD }, contact_language_field: { type: "string", description: SF_FIELD }, crumb_field: { type: "string", description: "A custom field of customers. Goes with salesforce_field." }, salesforce_field: { type: "string", description: SF_FIELD } } },
    async run({ session, args }) {
      manager(session);
      await connected(session, "salesforce");
      if (!Object.keys(args).some(k => given(args, k))) bad("Say what to change.");
      if (given(args, "crumb_field") !== given(args, "salesforce_field")) bad("crumb_field and salesforce_field go together.");
      const ws = session.workspace.id, fields = await listFields(ws, "account");
      // A name Salesforce doesn't have would break every sync after this one.
      const pick = async (k: string, on: "Account" | "Contact") => {
        if (!given(args, k)) return undefined;
        if (none(args[k])) return null;
        return named(good(await listSalesforceAccountFields(on)).fields.map(f => ({ id: f.name.toLowerCase(), name: f.label, api: f.name })), args[k], "Salesforce field").api;
      };
      const map = given(args, "crumb_field") ? { fieldId: named(fields.map(f => ({ id: f.id, name: f.label })), args.crumb_field, "field").id, sfField: (await pick("salesforce_field", "Account"))! } : undefined;
      good(await saveSalesforceSync({ writeBack: args.write_back as boolean | undefined, renewalField: await pick("renewal_field", "Account"), contactLanguageField: await pick("contact_language_field", "Contact"), map }));
      const now = resolveCrmSync((await refresh(session)).crmSync);
      return { ok: true, write_back: now.writeBack, renewal_field: now.renewalField, contact_language_field: now.contactLanguageField, field_map: fields.map(f => ({ crumb_field: f.label, salesforce_field: now.fieldMap[f.id] ?? null })) };
    },
  }),
  appTool({
    name: "set_ticket_sync",
    writes: true,
    settings: true,
    description: "Change what Crumb sends to Linear and Jira. move_tickets moves a linked ticket when its request changes, by the statuses you map per team or project. evidence is the comment Crumb keeps on each linked ticket, which everyone who sees the ticket can read. jira_site finishes connecting a login that has several. Admins only.",
    input: {
      properties: {
        move_tickets: { type: "boolean" }, evidence: { type: "array", items: { type: "string", enum: EVIDENCE_FIELDS }, maxItems: 4, description: "What the comment shows: number of requests, revenue, top customers, quotes. An empty list turns it off." },
        tool: { type: "string", enum: ["linear", "jira"] }, target: { type: "string", description: "The team or project the statuses are for, with tool." },
        ...Object.fromEntries(PUSHED_STATUSES.map(s => [s, { type: "string", description: `The ticket status for ${s}, or "none".` }])), use_suggested: { type: "boolean", description: "Fill the statuses you leave out from Crumb's suggestion." },
        jira_site: { type: "string", description: "The site's name or address." },
      },
    },
    async run({ session, args }) {
      manager(session);
      const w = session.workspace, tool = args.tool as "linear" | "jira" | undefined, maps = PUSHED_STATUSES.some(s => given(args, s)) || args.use_suggested === true;
      if (!maps && !["move_tickets", "evidence", "jira_site"].some(k => given(args, k))) bad("Say what to change.");
      if (maps && !(tool && given(args, "target"))) bad("Statuses need tool and target.");
      if (!w.linearAccessToken && !w.jiraAccessToken) bad("Neither Linear nor Jira is connected.");
      const wrong = (args.evidence as string[] | undefined)?.find(e => !EVIDENCE_FIELDS.includes(e as EvidenceField));
      if (wrong !== undefined) bad(`evidence takes: ${EVIDENCE_FIELDS.join(", ")}.`);
      if (given(args, "jira_site")) {
        const clean = (v: string) => v.trim().toLowerCase().replace(/\/+$/, ""), { sites } = good(await listJiraSites()), q = clean(String(args.jira_site));
        const site = sites.find(s => s.id === q || clean(s.url) === q) ?? named(sites, args.jira_site, "Jira site");
        good(await setJiraSite(site.id));
        await refresh(session);
      }
      let statuses: Record<string, string | null> | undefined;
      if (maps) {
        const target = (await findTarget(tool!, args.target))!, st = good(await loadTrackerStates(tool!, target)), next: Record<string, string> = { ...(args.use_suggested ? st.suggested : {}), ...st.mapping };
        for (const s of PUSHED_STATUSES) if (given(args, s)) { if (none(args[s])) delete next[s]; else next[s] = named(st.states, args[s], "ticket status").id; }
        good(await saveStatusMapping(tool!, target, next));
        await refresh(session);
        statuses = Object.fromEntries(PUSHED_STATUSES.map(s => [s, st.states.find(x => x.id === next[s])?.name ?? null]));
      }
      const e = args.evidence as EvidenceField[] | undefined, was = resolveSyncConfig(session.workspace.ticketSync).evidence;
      if (given(args, "move_tickets") || e) good(await saveSyncOptions({ pushStatus: args.move_tickets as boolean | undefined, ...(e ? { evidence: { enabled: e.length > 0, fields: e.length ? e : was.fields } } : {}) }));
      const now = resolveSyncConfig((await refresh(session)).ticketSync);
      return { ok: true, move_tickets: now.pushStatus, evidence: now.evidence.enabled ? now.evidence.fields : [], ...(statuses ? { target: String(args.target), statuses } : {}), ...(given(args, "jira_site") ? { jira_site: session.workspace.jiraSiteUrl } : {}) };
    },
  }),
  appTool({
    name: "set_github",
    writes: true,
    settings: true,
    description: "Choose the GitHub repositories Crumb uses, and the ones whose issues and discussions come in as requests. write_back: true labels and comments on those public issues when a request's status changes. A repository added to read_from is read from now on. What you leave out stays. Admins only.",
    input: {
      properties: {
        repositories: { type: "array", items: { type: "string" }, maxItems: 500, description: "Like acme/app. Replaces the list. [\"all\"] is every repository." }, read_from: { type: "array", items: { type: "string" }, maxItems: 50, description: "Replaces the list. An empty list stops reading." },
        read: { type: "string", enum: ["both", "issues", "discussions"] }, only_with_label: { type: "string", description: "Only issues with this label, or \"none\"." }, write_back: { type: "boolean" },
      },
    },
    async run({ session, args, link }) {
      manager(session);
      if (!Object.keys(args).some(k => given(args, k))) bad("Say what to change.");
      await connected(session, "github");
      const all = good(await listGithubRepos()).repos, find = (names: string[]) => names.map(n => all.find(r => r.name.toLowerCase() === n.trim().toLowerCase()) ?? bad(`Crumb can't see the repository "${n}". A person adds it on GitHub or at ${link(at("github"))}. Nothing was changed.`));
      const picks = args.repositories as string[] | undefined, every = picks?.length === 1 && /^all$/i.test(picks[0]!), uses = !picks || every ? null : find(picks), from = given(args, "read_from") ? find(args.read_from as string[]).map(r => r.name) : null;
      const scope = uses ?? (picks ? null : session.workspace.githubRepos?.picked ?? null), out = from?.find(r => scope && !scope.some(p => p.name === r));
      if (out) bad(`Crumb doesn't use ${out}. Add it to repositories too. Nothing was changed.`);
      if (picks) { good(await saveGithubRepos(uses ? uses.map(r => r.id) : null)); await refresh(session); }
      if (["read_from", "read", "only_with_label", "write_back"].some(k => given(args, k))) {
        const was = readGithubIngest(session.workspace.githubIngest);
        good(await saveGithubIngest({
          repos: from ?? was.repos, read: (args.read as "both" | undefined) ?? (was.issues && was.discussions ? "both" : was.issues ? "issues" : "discussions"),
          label: given(args, "only_with_label") ? (none(args.only_with_label) ? "" : String(args.only_with_label)) : was.label ?? "", writeBack: (args.write_back as boolean | undefined) ?? was.writeBack,
        }));
      }
      const w = await refresh(session), g = readGithubIngest(w.githubIngest);
      return { ok: true, repositories: w.githubRepos ? w.githubRepos.picked.map(r => r.name) : "all", read_from: g.repos, read: g.issues && g.discussions ? "both" : g.issues ? "issues" : "discussions", only_with_label: g.label, write_back: g.writeBack };
    },
  }),
  appTool({
    name: "set_discord",
    writes: true,
    settings: true,
    description: "Choose the Discord forums whose posts come in as requests, and the channels where a message comes in once somebody reacts with the emoji. What you leave out stays. Admins only.",
    input: { properties: { forums: { type: "array", items: { type: "string" }, maxItems: 50, description: "Names or ids. Replaces the list." }, channels: { type: "array", items: { type: "string" }, maxItems: 50, description: "Names or ids. Replaces the list." }, emoji: { type: "string" } } },
    async run({ session, args }) {
      manager(session);
      if (!Object.keys(args).some(k => given(args, k))) bad("Say what to change.");
      await connected(session, "discord");
      const was = readDiscord(session.workspace.discord), r = good(await listDiscordChannels()), forums = asRows(r.forums), channels = asRows(r.channels);
      const pick = (k: "forums" | "channels", from: typeof forums, what: string) => (given(args, k) ? (args[k] as string[]).map(n => named(from, noHash(n), what).id) : was[k]);
      good(await saveDiscord({ forums: pick("forums", forums, "forum"), channels: pick("channels", channels, "channel"), emoji: text(args.emoji) ?? was.emoji }));
      const now = readDiscord((await refresh(session)).discord), names = (ids: string[], from: typeof forums) => ids.map(id => from.find(x => x.id === id)?.name ?? id);
      return { ok: true, forums: names(now.forums, forums), channels: names(now.channels, channels), emoji: now.emoji };
    },
  }),
  appTool({
    name: "set_servicenow_cases",
    writes: true,
    settings: true,
    description: "Turn customer cases from ServiceNow into requests, picked by an encoded query, or stop. Crumb tries the query before it saves. Admins only.",
    input: { properties: { on: { type: "boolean" }, query: { type: "string", description: "An encoded query, like category=feedback. Leave it out to keep the one that is set." }, days_back: { type: "integer", enum: [0, 7, 30] as unknown as string[], description: "How far back the first read goes. 0 starts now." } }, required: ["on"] },
    async run({ session, args }) {
      manager(session);
      await connected(session, "servicenow");
      good(await saveServicenowCases({ on: args.on === true, query: given(args, "query") ? String(args.query) : session.workspace.trackers?.servicenow?.csm?.query ?? "", startDays: Number(args.days_back ?? 0) }));
      const c = (await refresh(session)).trackers!.servicenow!.csm!;
      return { ok: true, read_cases: c.on, case_query: c.query, reads_from: c.cursor };
    },
  }),
  appTool({
    name: "set_cohorts",
    writes: true,
    settings: true,
    description: `Choose which PostHog or Amplitude cohorts Crumb pulls, so requests can be filtered by them. At most ${MAX_SELECTED}. Admins only.`,
    input: { properties: { tool: { type: "string", enum: ["posthog", "amplitude"] }, turn_on: { type: "array", items: { type: "string" }, maxItems: MAX_SELECTED, description: "Cohorts by name or id." }, turn_off: { type: "array", items: { type: "string" }, maxItems: 100 } }, required: ["tool"] },
    async run({ session, args }) {
      manager(session);
      const tool = args.tool as AnalyticsProvider, ws = session.workspace.id;
      await connected(session, tool);
      const all = await loadCohorts(ws, tool), find = (k: string) => ((args[k] as string[] | undefined) ?? []).map(n => named(all, n, "cohort")), off = find("turn_off"), on = find("turn_on");
      if (!on.length && !off.length) bad("Pass turn_on or turn_off.");
      for (const c of off) good(await setCohortSelected(c.id, false));
      for (const c of on) good(await setCohortSelected(c.id, true));
      return { ok: true, on: (await loadCohorts(ws, tool)).filter(c => c.selected).map(c => ({ name: c.name, people: c.size, known_here: c.matched })) };
    },
  }),
  appTool({
    name: "set_session_recording",
    writes: true,
    settings: true,
    description: "Let customers send a recording of their session with a request, or stop offering it. While on, the widget keeps the last 2 minutes in the visitor's browser and sends them only after the customer turns recording on. Admins only.",
    input: { properties: { on: { type: "boolean" } }, required: ["on"] },
    async run({ session, args }) {
      manager(session);
      if (args.on === true && !hasFeature(session.workspace, "session_record")) bad("Session recording isn't in this workspace's plan.");
      good(await setSessionRecordEnabled(args.on === true));
      return { ok: true, session_recording: args.on === true };
    },
  }),
  appTool({
    name: "save_review_source",
    writes: true,
    settings: true,
    description: "Rename or change a source of app reviews and public posts, or add a public Discourse forum. Every other new source needs a key: it returns the page where a person pastes it. Admins only.",
    input: {
      properties: {
        source: SOURCE, kind: { type: "string", enum: SOURCE_FORMS.map(f => f.kind), description: "For a new one." }, name: { type: "string" },
        settings: { type: "object", description: `What it reads. ${SOURCE_FORMS.map(f => `${f.kind}: ${f.fields.map(x => x.key).join(", ")}`).join(". ")}. What you leave out stays.` },
      },
    },
    async run({ session, args, link }) {
      manager(session);
      const rows = await loadSources(session.workspace.id), was = given(args, "source") ? named(rows, args.source, "source") : null, kind = was?.kind ?? args.kind ?? bad("kind is required for a new source.");
      const form = SOURCE_FORMS.find(f => f.kind === kind)!, wants = (args.settings ?? {}) as Record<string, unknown>, page = link(`${HUB}#reviews`);
      const wrong = Object.keys(wants).find(k => !form.fields.some(f => f.key === k));
      if (wrong) bad(`${form.label} has no setting "${wrong}". It takes: ${form.fields.map(f => f.key).join(", ")}.`);
      if (!was && !form.secretOptional) return { ok: false, saved: false, open: page, note: `${form.label} needs a key. A person pastes it on this page. ${form.help}` };
      const old = Object.fromEntries(Object.entries((was?.config ?? {}) as Record<string, unknown>).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : String(v)]));
      if (was?.secret && given(wants, "baseUrl") && String(wants.baseUrl).trim() !== old.baseUrl) return { ok: false, saved: false, open: page, note: "This source has a key, and a new address would get it. A person changes the address on this page." };
      good(await saveSource({ id: was?.id, kind: form.kind, name: text(args.name) ?? was?.name ?? "", config: { ...old, ...Object.fromEntries(Object.entries(wants).map(([k, v]) => [k, String(v ?? "")])) }, secret: "" }));
      const now = (await loadSources(session.workspace.id)).find(r => (was ? r.id === was.id : !rows.some(x => x.id === r.id)))!;
      return { ok: true, source: { source_id: now.id, name: now.name, kind: now.kind, settings: now.config } };
    },
  }),
  appTool({
    name: "remove_review_source",
    writes: true,
    settings: true,
    description: "Stop reading a source of app reviews or public posts and forget its key. The reviews and posts it brought in stay. Admins only.",
    input: { properties: { source: SOURCE }, required: ["source"] },
    async run({ session, args }) {
      manager(session);
      const s = named(await loadSources(session.workspace.id), args.source, "source");
      good(await removeSource(s.id));
      return { ok: true, removed: s.name };
    },
  }),
  appTool({
    name: "update_webhook",
    writes: true,
    settings: true,
    description: "Turn a webhook on or off, or change the events it gets. Its address and secret stay as they are: a person makes a new webhook at new_webhook in list_connections. Admins only.",
    input: { properties: { webhook: WEBHOOK, on: { type: "boolean" }, events: { type: "array", items: { type: "string", enum: EVENT_TYPES }, maxItems: EVENT_TYPES.length, description: `Replaces the list. There are: ${EVENT_TYPES.join(", ")}.` } }, required: ["webhook"] },
    async run({ session, args }) {
      manager(session);
      const ws = session.workspace.id, h = named(await loadWebhooks(ws), args.webhook, "webhook"), events = args.events as string[] | undefined;
      if (!given(args, "on") && !events) bad("Say what to change.");
      const wrong = events?.find(e => !(EVENT_TYPES as readonly string[]).includes(e));
      if (wrong) bad(`No event "${wrong}". There are: ${EVENT_TYPES.join(", ")}.`);
      if (events) good(await setWebhookEvents(h.id, events));
      if (given(args, "on")) good(await setWebhookActive(h.id, args.on === true));
      const now = (await loadWebhooks(ws)).find(x => x.id === h.id)!;
      return { ok: true, webhook: { webhook_id: now.id, url: now.url, on: now.active, events: now.events } };
    },
  }),
  appTool({
    name: "delete_webhook",
    writes: true,
    settings: true,
    description: "Delete a webhook with its secret and its log. To pause one, use update_webhook. Admins only.",
    input: { properties: { webhook: WEBHOOK }, required: ["webhook"] },
    async run({ session, args }) {
      manager(session);
      const h = named(await loadWebhooks(session.workspace.id), args.webhook, "webhook");
      good(await deleteWebhook(h.id));
      return { ok: true, deleted: h.url };
    },
  }),
  appTool({
    name: "send_test",
    writes: true,
    settings: true,
    description: "Send a test message to a webhook, or to the connected Microsoft Teams channel. Admins only.",
    input: { properties: { webhook: WEBHOOK, teams: { type: "boolean" } } },
    async run({ session, args }) {
      manager(session);
      if (given(args, "webhook") === (args.teams === true)) bad("Pass webhook or teams.");
      if (args.teams) { await connected(session, "teams"); const r = await testTeamsWebhook(); return { ok: true, delivered: r.ok, ...(r.ok ? {} : { result: "Teams didn't take the message." }) }; }
      const h = named(await loadWebhooks(session.workspace.id), args.webhook, "webhook"), r = good(await sendTestWebhook(h.id));
      return { ok: true, delivered: r.delivered, result: r.message };
    },
  }),
  appTool({
    name: "disconnect_app",
    writes: true,
    description: "Disconnect an app you connected to Crumb, such as Claude. It stops at once, this connection too if you name it, and you sign in again to bring it back.",
    input: { properties: { app: { type: "string", description: "The app's name or app_id from connected_apps in list_access." } }, required: ["app"] },
    async run({ session, args }) {
      const mine = (await listGrants(session.workspace.id)).filter(g => g.userId === session.user.id), app = named([...new Map(mine.map(g => [g.clientId, { id: g.clientId, name: g.app }])).values()], args.app, "app of yours");
      good(await disconnectApp(app.id, session.user.id) as { ok: boolean; error: string });
      return { ok: true, disconnected: app.name };
    },
  }),
  appTool({
    name: "revoke_access",
    writes: true,
    settings: true,
    description: "Take away access for good: an API key, an app an admin registered, or a teammate's connection to an app (app with teammate). It stops at once, and whatever uses it stops working. list_access names them. Ask the person first. Admins only.",
    input: { properties: { api_key: { type: "string", description: "The key's name or key_id." }, app: { type: "string", description: "The app's name or app_id." }, teammate: { type: "string", description: "Only this teammate's connection to the app, by name." } } },
    async run({ session, args }) {
      if (!may(session.user, "keys.create")) bad("Only workspace admins can take access away.");
      if (given(args, "api_key") === given(args, "app")) bad("Pass api_key or app.");
      const ws = session.workspace.id;
      if (given(args, "api_key")) {
        const k = named(await keysOf(ws), args.api_key, "key");
        good(await revokeApiKey(k.id));
        return { ok: true, revoked: k.name, key: `${k.prefix}…` };
      }
      if (given(args, "teammate")) {
        const all = await listGrants(ws), app = named([...new Map(all.map(g => [g.clientId, { id: g.clientId, name: g.app }])).values()], args.app, "connected app");
        const who = named([...new Map(all.filter(g => g.clientId === app.id).map(g => [g.userId, { id: g.userId, name: g.user }])).values()], args.teammate, "teammate with this app");
        good(await disconnectApp(app.id, who.id) as { ok: boolean; error: string });
        return { ok: true, disconnected: app.name, teammate: who.name };
      }
      const a = named(await appsOf(ws), args.app, "registered app");
      good(await removeApp(a.id) as { ok: boolean; error: string });
      return { ok: true, deleted: a.name };
    },
  }),
];
