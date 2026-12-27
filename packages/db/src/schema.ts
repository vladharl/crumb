import { relations, sql } from "drizzle-orm";
import {
  pgTable,
  text,
  uuid,
  varchar,
  timestamp,
  integer,
  boolean,
  unique,
  index,
  uniqueIndex,
  doublePrecision,
  bigint,
  date,
  jsonb,
  primaryKey,
  customType,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

// ─── pgvector column type ────────────────────────────────────
// Drizzle 0.36's pg-core has no native vector type, so we declare one. The
// dimension is fixed at the column level (pgvector requires it) and MUST match
// the embedding model configured in lib/ai/embeddings.ts (AISTACK_EMBEDDINGS_MODEL).
// We pin 1024 and also store the model+dim per row (see itemEmbeddings) so a
// model swap is detectable and never silently mixes incompatible vector spaces.
// pgvector accepts/emits the literal "[a,b,c]" text form, which postgres.js
// passes through verbatim.
export const VECTOR_DIM = 1024;
const vector1024 = customType<{ data: number[]; driverData: string }>({
  dataType() {
    return `vector(${VECTOR_DIM})`;
  },
  toDriver(value: number[]): string {
    return `[${value.join(",")}]`;
  },
  fromDriver(value: string): number[] {
    return JSON.parse(value) as number[];
  },
});

// ─── workspaces (vendor side) ────────────────────────────────
// workspaces.integration_alerts, keyed by provider id ("slack", "jira",
// "hubspot", ...). `reason` is a short code the UI maps to a sentence (never
// shown raw); `at` is an ISO-8601 timestamp.
export type IntegrationAlert = { reason: string; at: string };
export type IntegrationAlerts = Partial<Record<string, IntegrationAlert>>;

export const workspaces = pgTable("workspaces", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: varchar("slug", { length: 64 }).notNull().unique(),
  name: text("name").notNull(),
  // Launcher tab background — a warm ink the loop mark sits inside.
  launcherBg: varchar("launcher_bg", { length: 16 }).notNull().default("#1C1A17"),
  // Brand accent — used for the loop-news dot on the launcher and
  // sparingly as an accent on the dashboard.
  accent: varchar("accent", { length: 16 }).notNull().default("#2F5BFF"),
  // The language customers get when Crumb doesn't know theirs (lib/i18n):
  // emails to a customer with no language on file, and the public pages for a
  // browser in a language Crumb lacks.
  locale: varchar("locale", { length: 16 }).notNull().default("en"),
  // Which viewport edge the whisper-tab launcher docks to.
  launcherEdge: varchar("launcher_edge", { length: 8 }).notNull().default("right"), // right | left
  // Whether crumb shows its own launcher tab. `hidden` lets a site that
  // already runs Intercom/Zendesk/etc. drive crumb via window.crumb.open()
  // from their existing chat widget — avoiding two competing widgets.
  launcherVisibility: varchar("launcher_visibility", { length: 16 }).notNull().default("auto"), // auto | always | hidden
  // Pixel nudge along the docked edge (positive = down from center), so the
  // tab can clear anything the host renders mid-edge.
  launcherOffsetY: integer("launcher_offset_y").notNull().default(0),
  // When a widget embed first called GET /api/v1/me — the "widget installed"
  // signal. Stamped once (only while NULL); the Install page's Try-it preview
  // never sets it.
  widgetFirstPingAt: timestamp("widget_first_ping_at", { withTimezone: true }),
  // When the 24-hour check-in email went to the admin (lib/checkin.ts); set
  // once, so a workspace never gets it twice.
  checkinSentAt: timestamp("checkin_sent_at", { withTimezone: true }),
  // Reverse trial (Cloud): new self-serve workspaces get Team until this time,
  // then fall back to Free unless they subscribe. Null = no trial.
  trialEndsAt: timestamp("trial_ends_at", { withTimezone: true }),
  // Lifecycle emails already sent to this workspace's admin (lib/lifecycle):
  // "install", "trial_ending", "trial_ended". Each goes at most once.
  lifecycleSent: text("lifecycle_sent").array(),
  // Startup or open-source program grant (lib/programs): "oss:<owner>/<repo>"
  // or "startup:<domain>". Set once; the grant itself is a 12-month trialEndsAt.
  programGrant: text("program_grant"),
  // Account digests: a recap email to each customer account of what shipped,
  // what's in progress and what's planned. null = off (the default);
  // "weekly" | "monthly". newsOnly skips an account none of whose requests
  // changed status during the period.
  accountDigest: varchar("account_digest", { length: 8 }),
  accountDigestNewsOnly: boolean("account_digest_news_only").notNull().default(true),
  // Insights: the team's first-reply target in hours (the "answered within"
  // share), and when the last spike alert went out (at most one a week).
  firstReplyTargetHours: integer("first_reply_target_hours").notNull().default(24),
  // The question cards on Home, in order (lib/home-cards.ts ids). Admins pick
  // them; null = the default five.
  homeCards: text("home_cards").array(),
  // Home cards the admin set to full width. Null = the built-in widths.
  homeWide: text("home_wide").array(),
  // When an admin chose "Skip setup" on Home. The checklist stays in Settings.
  setupSkippedAt: timestamp("setup_skipped_at", { withTimezone: true }),
  // Answers from the get started guide (/start, lib/setup.ts). Null: never opened.
  setup: jsonb("setup").$type<SetupAnswers>(),
  // Also email customers whose request came from a connected tool or a file
  // (lib/feedback/source.ts). Off: they never asked to hear from Crumb.
  emailOtherSources: boolean("email_other_sources").notNull().default(false),
  insightAlertAt: timestamp("insight_alert_at", { withTimezone: true }),
  nextItemSeq: integer("next_item_seq").notNull().default(1),
  // HS256 secret used to verify widget identity JWTs. 64 hex chars = 32 bytes.
  signingSecret: text("signing_secret").notNull().default(sql`encode(gen_random_bytes(32), 'hex')`),
  // Where the widget is embedded — used to build `?crumb_open=FB-N` deep
  // links in customer notification emails. Null means "no deep link;
  // tell customers to open Crumb inside <workspace> manually".
  productUrl: text("product_url"),
  // Per-workspace counter for initiative short IDs (IN-1, IN-2, …).
  // Mirrors the next_item_seq pattern.
  nextInitiativeSeq: integer("next_initiative_seq").notNull().default(1),

  // ── Slack install (workspace-level OAuth) ────────────────────
  // When non-null, the workspace has connected Slack and the bot token
  // can DM users back. bot_user_id is the Slack id of "Crumb" inside the
  // installed workspace, used to ensure we never reply to ourselves.
  slackTeamId:      text("slack_team_id"),
  slackTeamName:    text("slack_team_name"),
  slackBotToken:    text("slack_bot_token"),
  slackBotUserId:   text("slack_bot_user_id"),
  slackInstalledAt: timestamp("slack_installed_at", { withTimezone: true }),

  // ── Linear install (workspace-level OAuth) ───────────────────
  // Bearer token + the default team this workspace pushes new tickets to.
  linearAccessToken: text("linear_access_token"),
  linearTeamId:      text("linear_team_id"),
  linearTeamName:    text("linear_team_name"),
  // The Linear org the token belongs to, recorded by the OAuth callback.
  // Inbound webhooks are scoped by it (identifiers like ENG-42 repeat across
  // orgs). Null for installs connected before the callback recorded it; the
  // webhook scopes those by the org's URL key in each item's issue URL.
  linearOrganizationId: text("linear_organization_id"),
  linearInstalledAt: timestamp("linear_installed_at", { withTimezone: true }),
  // Linear access tokens last 24 hours (refresh tokens for every OAuth app
  // since 2026-04-01). Sealed at rest like the access token. Null for installs
  // connected before refresh was stored: those reconnect once.
  linearRefreshToken:   text("linear_refresh_token"),
  linearTokenExpiresAt: timestamp("linear_token_expires_at", { withTimezone: true }),

  // ── Jira install (Atlassian Cloud 3LO) ───────────────────────
  // cloud_id is discovered from /accessible-resources after token exchange
  // and re-checked on every refresh — it can drift if the user reinstalls
  // to a different site with the same refresh token.
  jiraAccessToken:        text("jira_access_token"),
  jiraRefreshToken:       text("jira_refresh_token"),
  jiraTokenExpiresAt:     timestamp("jira_token_expires_at", { withTimezone: true }),
  jiraCloudId:            text("jira_cloud_id"),
  jiraSiteUrl:            text("jira_site_url"),
  jiraDefaultProjectKey:  text("jira_default_project_key"),
  jiraInstalledAt:        timestamp("jira_installed_at", { withTimezone: true }),

  // ── Two-way ticket sync settings (Linear + Jira) ─────────────
  // Status mapping per Linear team and Jira project, the evidence comment and
  // the auto-ship rule. Shape and defaults live in lib/ticket-sync-config.ts;
  // null means every default (push off, evidence off, auto-ship off).
  ticketSync: jsonb("ticket_sync").$type<TicketSyncConfig>(),

  // ── GitHub App install ───────────────────────────────────────
  // No access_token here — installation tokens expire in 1h, we mint per
  // call from the App's JWT and cache in module memory.
  githubAppInstallId:      text("github_app_install_id"),
  githubAppInstallAccount: text("github_app_install_account"),
  githubDefaultRepo:       text("github_default_repo"),
  // The repositories this workspace may use. Null: every one the installation
  // reaches. Several workspaces can hold one installation; each one that joined
  // later is limited to its picks (apps/dashboard/lib/integrations/github-scope.ts).
  githubRepos:             jsonb("github_repos").$type<GithubRepoScope>(),
  githubInstalledAt:       timestamp("github_installed_at", { withTimezone: true }),
  // Community ingest from GitHub issues and discussions, and status written
  // back to them. Shape and defaults in apps/dashboard/lib/integrations/github-ingest-config.ts.
  githubIngest: jsonb("github_ingest").$type<GithubIngestConfig>(),

  // ── Discord (community ingest) ───────────────────────────────
  // The server the Crumb bot was added to, and what it reads. Shape and
  // defaults in apps/dashboard/lib/integrations/discord-config.ts.
  discord: jsonb("discord").$type<DiscordConfig>(),

  // ── HubSpot CRM install (OAuth) ──────────────────────────────
  // One-way sync of Companies → accounts + ARR. Tokens are sealed at rest
  // (lib/crypto-at-rest). portal_id identifies the connected HubSpot account.
  hubspotAccessToken:    text("hubspot_access_token"),
  hubspotRefreshToken:   text("hubspot_refresh_token"),
  hubspotTokenExpiresAt: timestamp("hubspot_token_expires_at", { withTimezone: true }),
  hubspotPortalId:       text("hubspot_portal_id"),
  hubspotInstalledAt:    timestamp("hubspot_installed_at", { withTimezone: true }),
  // The company property ARR syncs from, chosen by an admin after connecting
  // (never guessed: annualrevenue is the company's own revenue). Null syncs
  // names only. Cleared on disconnect, since a reconnect may be another portal.
  hubspotArrField:       text("hubspot_arr_field"),

  // ── Salesforce CRM install (OAuth web-server flow) ───────────
  // instance_url is returned with the token and scopes every REST/SOQL call
  // (orgs live on per-instance hosts). Refresh-token lifecycle mirrors Jira.
  salesforceAccessToken:    text("salesforce_access_token"),
  salesforceRefreshToken:   text("salesforce_refresh_token"),
  salesforceInstanceUrl:    text("salesforce_instance_url"),
  salesforceTokenExpiresAt: timestamp("salesforce_token_expires_at", { withTimezone: true }),
  salesforceInstalledAt:    timestamp("salesforce_installed_at", { withTimezone: true }),
  // The Account field ARR syncs from; same rules as hubspot_arr_field.
  salesforceArrField:       text("salesforce_arr_field"),

  // ── The workspace's own Stripe, for ARR (lib/integrations/billing) ──
  // Not Crumb's billing (stripe_customer_id below). A pasted read-only key
  // (rk_… or sk_…) to the workspace's Stripe account, sealed at rest. ARR
  // comes from its active subscriptions.
  billingStripeKey:         text("billing_stripe_key"),
  billingStripeConnectedAt: timestamp("billing_stripe_connected_at", { withTimezone: true }),
  billingStripeSyncedAt:    timestamp("billing_stripe_synced_at", { withTimezone: true }),
  // Two-way Salesforce settings (renewal field, mapped account fields,
  // write-back). Shape and defaults live in lib/integrations/crm/config.ts;
  // null means every default.
  crmSync: jsonb("crm_sync").$type<CrmSyncConfig>(),
  // How the inbox "By score" sort ranks requests (apps/dashboard/lib/scoring.ts).
  // null is the built-in revenue priority.
  scoring: jsonb("scoring").$type<ScoringConfig>(),
  // The public idea portal (/<slug>/ideas). Shape and defaults live in
  // apps/dashboard/lib/portal/config.ts; null means off.
  portal: jsonb("portal").$type<PortalConfig>(),
  // Crumb Line, the AI feedback agent end customers talk to (lib/line/config.ts).
  line: jsonb("line").$type<LineConfig>(),
  // The background reviewer (apps/dashboard/lib/agent): which checks run on
  // its heartbeat. null means the defaults (on, suggest only).
  agent: jsonb("agent").$type<AgentConfig>(),
  // Decision log rules (apps/dashboard/lib/workflow.ts). null: today's rules,
  // a reason only for Won't ship, Set aside and Duplicate.
  workflow: jsonb("workflow").$type<WorkflowConfig>(),
  // Fixes that start and ship by themselves (apps/dashboard/lib/fix/auto.ts).
  // null: off.
  fix: jsonb("fix").$type<FixConfig>(),
  // Mass notices: send rate and the marketing tools a notice can hand off to.
  // Secrets are sealed (lib/crypto-at-rest). NULL: email only, default rate.
  notices: jsonb("notices").$type<NoticeConfig>(),
  // Azure DevOps and ServiceNow (lib/integrations/azure-devops.ts, servicenow.ts).
  trackers: jsonb("trackers").$type<TrackerConfig>(),
  // Customer success platforms (lib/integrations/gainsight.ts). Secrets are
  // sealed. Pendo and Qualtrics are feedback connections instead.
  success: jsonb("success").$type<SuccessConfig>(),

  // ── MS Teams incoming webhook (vendor channel firehose; sealed) ──────
  // A Teams "Workflows"/incoming-webhook URL the workspace pastes; key events
  // (new submission, customer reply, status change) post an Adaptive Card here.
  // Not OAuth — a capability the vendor opts into by pasting a URL.
  teamsWebhookUrl:   text("teams_webhook_url"),
  teamsConnectedAt:  timestamp("teams_connected_at", { withTimezone: true }),

  // ── Automatic disconnects ────────────────────────────────────
  // When Crumb drops an integration on its own (revoked token, failed
  // refresh), the install columns above go null and this records why, keyed
  // by provider, so Settings can say so instead of it silently vanishing.
  // Null (or a missing key) means nothing to report; reconnecting clears it.
  integrationAlerts: jsonb("integration_alerts").$type<IntegrationAlerts>(),

  // ── Session Record (Cloud only) ──────────────────────────────
  // Vendor-side opt-in. The widget receives this flag in /me's response
  // and only injects the rrweb recorder bundle when true.
  sessionRecordEnabled: boolean("session_record_enabled").notNull().default(false),

  // ── Public pages ─────────────────────────────────────────────
  // Admin opt-in for the public /<slug>/roadmap and /<slug>/changelog pages.
  // Off by default: nothing is served publicly until an admin turns it on.
  publicPagesEnabled: boolean("public_pages_enabled").notNull().default(false),
  // A customer's own hostname for the public pages (feedback.acme.com), so
  // /ideas, /roadmap and /changelog are served there without /<slug>.
  // Lower case, unique. status: pending until the TXT record at
  // _crumb.<domain> holds "crumb-verify=<token>" (and, on Cloud with
  // Cloudflare for SaaS set up, the Cloudflare hostname and its TLS are
  // active); then active. Only an active domain is routed
  // (apps/dashboard/middleware.ts, lib/custom-domain.ts).
  customDomain:          varchar("custom_domain", { length: 253 }).unique(),
  customDomainStatus:    varchar("custom_domain_status", { length: 16 }),
  customDomainToken:     varchar("custom_domain_token", { length: 64 }),
  customDomainCfId:      varchar("custom_domain_cf_id", { length: 64 }),
  customDomainError:     text("custom_domain_error"),
  customDomainCheckedAt: timestamp("custom_domain_checked_at", { withTimezone: true }),

  // ── Stripe (Cloud only; self-host leaves these NULL) ─────────
  // The Stripe webhook handler keeps these in sync from Stripe's
  // subscription events; entitlement helpers in lib/tier read them. plan_id
  // is the canonical name we use internally ("free" | "team" | "growth");
  // mapping to a Stripe price ID lives in env config.
  stripeCustomerId:     text("stripe_customer_id"),
  stripeSubscriptionId: text("stripe_subscription_id"),
  subscriptionStatus:   varchar("subscription_status", { length: 32 }),
    // null | trialing | active | past_due | canceled | incomplete | …
  currentPeriodEnd:     timestamp("current_period_end", { withTimezone: true }),
  planId:               varchar("plan_id", { length: 32 }).notNull().default("free"),
  // Where the self-serve signup came from: "ref=<slug>;utm_source=badge;…" or
  // "referer=<host>". Copied from pending_signups when the link is confirmed.
  // Feeds the weekly growth scoreboard; null for operator-made workspaces.
  signupSource:         text("signup_source"),

  // ── Privacy and AI controls (lib/privacy) ─────────────────────
  // ai_disabled turns every AI feature off for the workspace, whatever the
  // plan: lib/usage consumeAi refuses the unit, so nothing reaches a model.
  // ai_off_sources turns it off for items from those sources only ("native"
  // stands for the widget, the dashboard and the API, whose source is null).
  // ai_fallback_disabled keeps AI on the primary model only: the backup AI
  // server (AISTACK_FALLBACK_*) never sees this workspace's text.
  aiDisabled:         boolean("ai_disabled").notNull().default(false),
  aiOffSources:       text("ai_off_sources").array(),
  aiFallbackDisabled: boolean("ai_fallback_disabled").notNull().default(false),
  // What lib/privacy/redact removes from customer text before it is stored
  // or sent to AI: card | ssn | bank | email | phone. Empty = redaction off.
  // Enterprise contract (set by the operator, not Stripe): unlocks SSO and
  // SCIM (ee/lib/sso). Self-host gets them with a license instead.
  enterprise: boolean("enterprise").notNull().default(false),
  // No monthly limit on AI, replay or usage events for this one workspace (set
  // by the operator). What it uses is still counted.
  unlimitedUsage: boolean("unlimited_usage").notNull().default(false),
  redactKinds: text("redact_kinds").array().notNull().default(sql`'{card,ssn,bank}'::text[]`),
  // ── Health information (lib/privacy/phi, Enterprise) ──────────
  // Health information is on when redact_kinds holds "phi". Then:
  // phi_scan_files: OCR reads uploaded screenshots and blacks out PHI;
  //   files it can't read (PDFs, Office) are held for a reviewer.
  // phi_vault: keep the original of what redaction changed, sealed
  //   (lib/crypto-at-rest), for phi_vault_days, in phi_vault.
  // phi_reviewer_ids: the teammates who may open originals and review
  //   reported PHI. Empty = workspace admins.
  phiScanFiles:   boolean("phi_scan_files").notNull().default(true),
  phiVault:       boolean("phi_vault").notNull().default(false),
  phiVaultDays:   integer("phi_vault_days").notNull().default(30),
  phiReviewerIds: uuid("phi_reviewer_ids").array().notNull().default(sql`'{}'::uuid[]`),

  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const workspaceUsers = pgTable("workspace_users", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  name: text("name").notNull(),
  role: varchar("role", { length: 16 }).notNull().default("pm"), // admin | pm | support | viewer
  // An owner's `role` is "admin" as well. Only an owner makes an owner, and
  // one must always stay (lib/team/access.ts).
  isOwner: boolean("is_owner").notNull().default(false),
  // A custom role decides access instead of `role` (lib/permissions.ts). Null:
  // the built-in role as is.
  customRoleId: uuid("custom_role_id").references((): AnyPgColumn => customRoles.id, { onDelete: "set null" }),
  initials: varchar("initials", { length: 4 }).notNull(),
  // Watermark used to compute the unread count on /notifications. NULL ⇒
  // never marked read, treat as epoch (everything is unread).
  notificationsLastReadAt: timestamp("notifications_last_read_at", { withTimezone: true }),
  // Watermark for the first-sign-in getting-started tour. NULL ⇒ the user has
  // never finished/skipped the walkthrough, so it auto-opens on next sign-in.
  // Stamped when they complete or dismiss it (and on manual relaunch).
  guideCompletedAt: timestamp("guide_completed_at", { withTimezone: true }),
  // One extra Home card this person pinned for themselves (lib/home-cards.ts
  // id). Null = none.
  homePin: text("home_pin"),
  // The order this person dragged their Home cards into (card ids). Null =
  // the team order. Ids not listed follow, in the team order.
  homeOrder: text("home_order").array(),
  // Home cards this person set to full width. Null = the team's widths.
  homeWide: text("home_wide").array(),
  // Slack user_id resolved by email lookup against the workspace's Slack
  // install. Cached so we don't hit users.lookupByEmail on every send.
  // Failed lookups stamp slack_lookup_failed_at so we don't retry constantly.
  slackUserId:           text("slack_user_id"),
  slackLookupFailedAt:   timestamp("slack_lookup_failed_at", { withTimezone: true }),
  // ── Identity provider (ee/lib/sso) ───────────────────────────
  // scim_external_id: the IdP's id for this person (SCIM externalId). Set on
  // users the IdP provisioned; null for everyone invited by hand.
  // deactivated_at: the IdP turned the person off (SCIM active=false or
  // DELETE). They can't sign in and their sessions are gone; their history
  // stays attributed. Null = active.
  scimExternalId: text("scim_external_id"),
  deactivatedAt:  timestamp("deactivated_at", { withTimezone: true }),
  // The role was changed in Crumb after a SCIM group set it: group mapping
  // leaves it alone until an admin gives it back.
  roleSetHere: boolean("role_set_here").notNull().default(false),
  // From this moment sign-in, sessions and API keys stop. Null = no end date.
  accessEndsAt: timestamp("access_ends_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniqEmail: unique().on(t.workspaceId, t.email),
}));

// Per-user notification preferences. One row per workspace_user (upsert on
// save). Delivery is "email" | "slack" | "none"; the Slack option is gated
// at the UI level on whether the workspace has the Slack app installed.
export const notificationPreferences = pgTable("notification_preferences", {
  workspaceUserId: uuid("workspace_user_id").primaryKey().references(() => workspaceUsers.id, { onDelete: "cascade" }),
  digestFrequency:           varchar("digest_frequency", { length: 16 }).notNull().default("daily"), // off | daily | weekly
  newSubmissionRealtime:     boolean("new_submission_realtime").notNull().default(true),
  replyRealtime:             boolean("reply_realtime").notNull().default(true),
  mentionRealtime:           boolean("mention_realtime").notNull().default(true),
  statusChangeRealtime:      boolean("status_change_realtime").notNull().default(false),
  clusterSuggestionsRealtime: boolean("cluster_suggestions_realtime").notNull().default(false),
  // Assignment alerts: tell this user right away when an item is assigned to them.
  assignedRealtime:          boolean("assigned_realtime").notNull().default(true),
  // Insights spike alerts ("bugs from Enterprise up 3x this week"). Sent only
  // when something changed, at most once a week per workspace.
  insightAlertsRealtime:     boolean("insight_alerts_realtime").notNull().default(true),
  delivery:                  varchar("delivery", { length: 16 }).notNull().default("email"), // email | slack | none
  // Digest watermark: when this user's last digest went out, so a user gets at
  // most one digest per period even if the sweep runs twice. NULL = never sent.
  lastDigestAt: timestamp("last_digest_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// A member's saved inbox filters. `query` holds the inbox URL's search params;
// names are unique per member.
// Replaced by saved_views (0099 copied the rows). Kept so the release before
// it still runs after a rollback; nothing reads or writes it now.
export const inboxViews = pgTable("inbox_views", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceUserId: uuid("workspace_user_id").notNull().references(() => workspaceUsers.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  query: text("query").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniqName: unique("inbox_views_user_name_uniq").on(t.workspaceUserId, t.name),
}));

export type InboxView = typeof inboxViews.$inferSelect;

// A saved view of the roadmap or the inbox: its filter and display, as that
// page's own URL query. `audience` says who sees it: everyone, the people in
// saved_view_people, or only the person who made it. Only that person changes
// it. A shared view outlives them: with no maker, whoever manages the
// workspace looks after it (lib/views/db.ts).
export const savedViews = pgTable("saved_views", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  workspaceUserId: uuid("workspace_user_id").references((): AnyPgColumn => workspaceUsers.id, { onDelete: "set null" }),
  page: varchar("page", { length: 16 }).notNull(), // roadmap | inbox
  name: varchar("name", { length: 60 }).notNull(),
  query: text("query").notNull(),
  audience: varchar("audience", { length: 8 }).notNull().default("me"), // everyone | some | me
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byPage: index("saved_views_workspace_page_idx").on(t.workspaceId, t.page),
  uniqName: unique("saved_views_user_page_name_uniq").on(t.workspaceUserId, t.page, t.name),
}));

export type SavedViewRow = typeof savedViews.$inferSelect;

export const savedViewPeople = pgTable("saved_view_people", {
  viewId: uuid("view_id").notNull().references(() => savedViews.id, { onDelete: "cascade" }),
  workspaceUserId: uuid("workspace_user_id").notNull().references(() => workspaceUsers.id, { onDelete: "cascade" }),
}, (t) => ({
  pk: primaryKey({ columns: [t.viewId, t.workspaceUserId] }),
}));

// A saved Insights view. `query` holds the Insights URL's search params.
// `shared` shows it to the whole team; otherwise only its owner sees it.
export const insightViews = pgTable("insight_views", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  workspaceUserId: uuid("workspace_user_id").notNull().references(() => workspaceUsers.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  query: text("query").notNull(),
  shared: boolean("shared").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWs: index("insight_views_workspace_idx").on(t.workspaceId),
}));

export type InsightView = typeof insightViews.$inferSelect;

// ─── dashboards ──────────────────────────────────────────────
// A named set of Insights cards over one filter (an Insights query string),
// optionally emailed on a schedule to chosen teammates.
export type DashboardSchedule = {
  freq: "off" | "daily" | "weekly";
  /** 0 = Sunday. Weekly only. */
  weekday?: number;
  /** Local hour, 0-23, in tz. */
  hour?: number;
  /** IANA time zone of whoever set the schedule. */
  tz?: string;
  /** workspace_users ids. */
  recipients?: string[];
  /** A Slack channel the Crumb bot is in. Posted without ARR (anyone in the channel can read it). */
  slack?: { id: string; name: string } | null;
};

export const dashboards = pgTable("dashboards", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  workspaceUserId: uuid("workspace_user_id").notNull().references(() => workspaceUsers.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 80 }).notNull(),
  query: text("query").notNull().default(""),
  cards: text("cards").array().notNull().default(sql`'{}'::text[]`),
  shared: boolean("shared").notNull().default(false),
  schedule: jsonb("schedule").$type<DashboardSchedule>().notNull().default({ freq: "off" }),
  lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWs: index("dashboards_workspace_idx").on(t.workspaceId),
}));

export type Dashboard = typeof dashboards.$inferSelect;

// ─── accounts (customer side) ────────────────────────────────
// ─── custom fields ───────────────────────────────────────────
// Fields a workspace adds to its requests (items) or accounts: segment, plan,
// region, "deal blocker", competitor. The values live on the row itself, in a
// custom_values jsonb keyed by the field's id, so a field rename never touches
// the values and a filter is one jsonb lookup. Shapes per type:
//   text: string · number: number · date: "YYYY-MM-DD" · select: string
//   (one of options) · multi_select: string[] (each one of options).
export type CustomFieldType = "text" | "number" | "date" | "select" | "multi_select";
export type CustomFieldEntity = "item" | "account";
export type CustomValue = string | number | string[];
export type CustomValues = Record<string, CustomValue>;

export const customFields = pgTable("custom_fields", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  entity: varchar("entity", { length: 16 }).notNull().$type<CustomFieldEntity>(),
  label: varchar("label", { length: 60 }).notNull(),
  type: varchar("type", { length: 16 }).notNull().$type<CustomFieldType>(),
  // Choices for select and multi_select, in display order. Empty otherwise.
  options: text("options").array().notNull().default(sql`'{}'::text[]`),
  // Order among the entity's fields, lower first.
  position: integer("position").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWs: index("custom_fields_workspace_idx").on(t.workspaceId, t.entity, t.position),
  uniqLabel: unique("custom_fields_label_uniq").on(t.workspaceId, t.entity, t.label),
}));

export type CustomField = typeof customFields.$inferSelect;

export const accounts = pgTable("accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  // bigint: enterprise ARR passes int4's ~$21M ceiling. mode "number" keeps
  // the JS surface a plain number (exact below 2^53 cents, ~$90T). Raw-SQL
  // reads and SUMs arrive from the driver as strings: Number() them.
  arrCents: bigint("arr_cents", { mode: "number" }).notNull().default(0),
  // Where arrCents came from. "manual" (a PM typed it) is never overwritten by
  // a CRM sync unless the workspace opts into letting the CRM win; "crm" rows
  // are kept fresh on each sync. Billing and identity sources rank below both
  // (lib/arr-sources.ts): stripe, then the widget token, then intercom. Shown
  // as "from Stripe" and the like beside the ARR pill.
  arrSource: varchar("arr_source", { length: 16 }).notNull().default("manual"), // manual | crm | stripe | import | token | intercom
  // Last account digest sent to this account's people (workspaces.accountDigest).
  digestSentAt: timestamp("digest_sent_at", { withTimezone: true }),
  // CRM linkage (feature 1). Set when an account is matched to / created from a
  // CRM Company. external_crm_id is the provider's record id; the unique index
  // below makes sync upserts idempotent.
  externalCrmProvider: varchar("external_crm_provider", { length: 16 }), // hubspot | salesforce
  externalCrmId: text("external_crm_id"),
  crmSyncedAt: timestamp("crm_synced_at", { withTimezone: true }),
  // ── Customer-side chat webhooks (feature: dual-side notifications) ──
  // The customer's own Slack/Teams channel incoming-webhook URL (sealed at
  // rest). When set, vendor replies / status changes / roadmap updates also
  // post a card there, alongside the customer email. Notifications only — no
  // per-customer OAuth. Per-account toggles parallel accountUsers.notify*.
  slackWebhookUrl: text("slack_webhook_url"),
  teamsWebhookUrl: text("teams_webhook_url"),
  notifyChatReplies: boolean("notify_chat_replies").notNull().default(true),
  notifyChatStatus:  boolean("notify_chat_status").notNull().default(true),
  notifyChatRoadmap: boolean("notify_chat_roadmap").notNull().default(true),
  since: timestamp("since", { withTimezone: true, mode: "date" }),
  // Values of the workspace's account custom fields, keyed by custom_fields.id.
  customValues: jsonb("custom_values").$type<CustomValues>().notNull().default({}),
  // Where it sits in a customer's hierarchy: "parent" (a chain or group),
  // "account" (the billing account, the default) or "location" (a site under
  // an account). Revenue impact rolls up through it without double counting
  // (crumb_item_impact in migration 0060).
  level: varchar("level", { length: 12 }).notNull().default("account"),
  // Salesforce ParentId, resolved to the parent's Crumb account on sync.
  parentAccountId: uuid("parent_account_id").references((): AnyPgColumn => accounts.id, { onDelete: "set null" }),
  // Next renewal: the mapped Account date field, else the earliest open
  // renewal opportunity's close date. Null when the CRM has neither.
  renewalDate: timestamp("renewal_date", { withTimezone: true, mode: "date" }),
  // What the customer success tools say about this account: Gainsight health,
  // renewal and risk, Pendo usage and NPS. Refreshed by the hourly crm-sync.
  success: jsonb("success").$type<AccountSuccess>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWs: index("accounts_workspace_idx").on(t.workspaceId),
  // Idempotent CRM upsert key. NULLs are distinct in Postgres, so non-CRM
  // accounts (both columns NULL) never collide here.
  uniqCrm: unique("accounts_crm_uniq").on(t.workspaceId, t.externalCrmProvider, t.externalCrmId),
}));

export const accountUsers = pgTable("account_users", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  name: text("name").notNull(),
  role: varchar("role", { length: 16 }).notNull().default("member"),
  initials: varchar("initials", { length: 4 }).notNull(),
  // Per-customer email notification prefs (the widget's Notifications view).
  // Each gates the matching customer-facing email; unsubscribedAll is the
  // master mute flipped by the one-click unsubscribe link.
  notifyReplies:   boolean("notify_replies").notNull().default(true),
  notifyStatus:    boolean("notify_status").notNull().default(true),
  notifyRoadmap:   boolean("notify_roadmap").notNull().default(true),
  unsubscribedAll: boolean("unsubscribed_all").notNull().default(false),
  // Capability token embedded in the unsubscribe link (no login needed).
  unsubToken: varchar("unsub_token", { length: 64 }).notNull().default(sql`encode(gen_random_bytes(32), 'hex')`),
  // Set when a teammate marks this submitter's feedback as spam. New
  // submissions and email replies from a blocked submitter are refused.
  // NULL = not blocked.
  blockedAt: timestamp("blocked_at", { withTimezone: true }),
  // The CRM contact this person matched by email (sync links, never creates).
  externalCrmId: text("external_crm_id"),
  // The language customer emails go out in (lib/email/customer-i18n.ts). Set by a
  // CRM contact field, the API, or by hand. NULL: picked per request from the
  // widget's browser language, then the detected language, then the
  // workspace's default (workspaces.locale), then English. A widget token's
  // locale claim also sets it.
  locale: varchar("locale", { length: 16 }),
  // E.164 mobile number ("+15551234567"), for people who reach the team by
  // text or phone (Crumb Line). Someone known only by phone gets a placeholder
  // email on the reserved .invalid domain (lib/line/contacts.ts), which the
  // email door refuses, so no path can mail them.
  phone: varchar("phone", { length: 20 }),
  // When the widget last loaded for them, or sent anything as them, to within
  // five minutes (lib/public-api). Null: not recorded, which is not "never":
  // recording began with this column.
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byAccount: index("account_users_account_idx").on(t.accountId),
  uniqEmail: unique().on(t.workspaceId, t.email),
  uniqPhone: uniqueIndex("account_users_ws_phone_uniq").on(t.workspaceId, t.phone).where(sql`phone IS NOT NULL`),
}));

// ─── CRM opportunities (pipeline revenue) ────────────────────
// Deals synced from the CRM, renewals included. amount_cents is the deal's
// amount in integer cents; stage_kind folds the CRM's stages into open, won
// and lost (IsClosed / IsWon on Salesforce) so pipeline sums never depend on
// stage names.
export type GithubRepoScope = {
  picked: Array<{ id: number; name: string }>;
  // What an admin proved on GitHub that they administer: picks come from here
  // only. Absent for the workspace that connected the installation first.
  allowed?: Array<{ id: number; name: string }>;
  // Crumb user id: the GitHub user id they signed in with to prove it. When
  // that person opens the list, `allowed` grows by what they administer now.
  by?: Record<string, number>;
};

export type GithubIngestConfig = {
  // owner/repo names to read. Empty: ingest is off.
  repos?: string[];
  issues?: boolean;
  discussions?: boolean;
  // Only issues carrying this label (any label when unset).
  label?: string | null;
  // Label and comment on linked issues when a request's status moves.
  writeBack?: boolean;
  // Per repo: the newest created_at already read (ISO), for the hourly pull.
  cursors?: Record<string, string>;
};

export type DiscordConfig = {
  guildId?: string;
  guildName?: string;
  installedAt?: string;
  // Forum channels: every new post comes in. Text channels: messages that get
  // the capture reaction come in.
  forums?: string[];
  channels?: string[];
  emoji?: string;
  // Per channel: the newest message or thread id already read (snowflake).
  cursors?: Record<string, string>;
};

export type LineConfig = {
  enabled?: boolean;
  // Shown as the agent's first message, after the AI disclosure.
  greeting?: string | null;
  // Who is emailed at once when a conversation is flagged for safety. Empty:
  // every admin.
  safetyEmails?: string[];
  // The account a caller lands in when they name no business.
  accountName?: string | null;
  // Conversations a day before new ones get the human-only path.
  dailyCap?: number;
  // Where the assistant points people with a sales question (price, plans,
  // a demo, a contract) and with anything outside product feedback. An email
  // or an https link. null: it says a person will reply.
  salesContact?: string | null;
  supportContact?: string | null;
};

export type PortalConfig = {
  // Show the Ideas tab on the public pages (they must be on too).
  enabled?: boolean;
  // "flagged": new posts show at once, flagged ones wait for a teammate.
  // "all": every new post waits for a teammate.
  approval?: "flagged" | "all";
  // Product map themes offered as boards. Empty: one board for everything.
  boards?: string[];
  // Accounts that get a private "Your team" board: only people at that
  // account see what's posted there.
  privateAccounts?: string[];
};

// repo: the one repository these settings hold for.
// `dial` is what a rule may start for a customer's bug: off, watch (decide and
// record, start nothing), draft, or ship (no approval). The limits only tighten what
// lib/fix/rules.ts allows. `paused`: Crumb stopped it by itself.
export type FixConfig = {
  repo?: string; by?: string | null;
  dial?: "off" | "watch" | "draft" | "ship"; lines?: number; files?: number; perDay?: number; never?: string[];
  paused?: { at: string; bad: number; of: number } | null; since?: string | null;
};

// requireDecision: Planned, Set aside and Won't ship each need a reason and a
// decision owner (status_events.owner_workspace_user_id).
export type WorkflowConfig = { requireDecision?: boolean };

// The background reviewer. mode "off" stops it; "suggest" puts every proposal
// in Needs you and acts only on a teammate's yes. `off` lists checks the team
// turned off (place, merge, vote, handoff).
export type AgentConfig = { mode?: "off" | "suggest"; off?: string[] };

export type ScoringConfig = { preset: "revenue" | "rice" | "custom"; name?: string; formula?: string };

export type CrmSyncConfig = {
  // Write request links and status back to Salesforce (needs the Crumb
  // package's Crumb_Request__c object). Default on.
  writeBack?: boolean;
  // Account date field that holds the renewal date. Unset: use the earliest
  // open renewal opportunity.
  renewalField?: string | null;
  // Crumb account custom field id → Salesforce Account field API name.
  fieldMap?: Record<string, string>;
  // Contact field API name holding the person's language (e.g. Language__c).
  // Fills account_users.locale on each sync. Unset: not read.
  contactLanguageField?: string | null;
};

export const crmOpportunities = pgTable("crm_opportunities", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  // Null while the opportunity's account isn't in Crumb yet.
  accountId: uuid("account_id").references(() => accounts.id, { onDelete: "set null" }),
  provider: varchar("provider", { length: 16 }).notNull(), // salesforce
  externalId: text("external_id").notNull(),
  name: text("name").notNull(),
  stage: text("stage"),
  stageKind: varchar("stage_kind", { length: 8 }).notNull().default("open"), // open | won | lost
  amountCents: bigint("amount_cents", { mode: "number" }).notNull().default(0),
  closeDate: timestamp("close_date", { withTimezone: true, mode: "date" }),
  // Type = Renewal (or Existing Business - Renewal).
  isRenewal: boolean("is_renewal").notNull().default(false),
  url: text("url"),
  syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniqExt: unique("crm_opportunities_ext_uniq").on(t.workspaceId, t.provider, t.externalId),
  byAccount: index("crm_opportunities_account_idx").on(t.accountId),
}));

// ─── billing customers (ARR from a billing system) ───────────
// One row per customer in the workspace's billing system (Stripe) with an
// active subscription. arr_cents is that customer's annualized recurring
// revenue. account_id is the Crumb account it counts toward: matched by email,
// email domain or name (match), or linked by hand (match = 'manual'). Null
// while unmatched; ignored rows stay out of the "Not matched" list.
export const billingCustomers = pgTable("billing_customers", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  provider: varchar("provider", { length: 16 }).notNull(), // stripe
  externalId: text("external_id").notNull(),
  name: text("name"),
  email: text("email"),
  arrCents: bigint("arr_cents", { mode: "number" }).notNull().default(0),
  currency: varchar("currency", { length: 3 }),
  accountId: uuid("account_id").references(() => accounts.id, { onDelete: "set null" }),
  match: varchar("match", { length: 8 }), // email | domain | name | manual
  ignored: boolean("ignored").notNull().default(false),
  syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniqExt: unique("billing_customers_ext_uniq").on(t.workspaceId, t.provider, t.externalId),
  byAccount: index("billing_customers_account_idx").on(t.accountId),
}));

export type BillingCustomer = typeof billingCustomers.$inferSelect;

// Which deals a request matters to. A link is made by a teammate, or by the
// Salesforce app when feedback is logged from an Opportunity record.
export const itemOpportunities = pgTable("item_opportunities", {
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  itemId: uuid("item_id").notNull().references(() => items.id, { onDelete: "cascade" }),
  opportunityId: uuid("opportunity_id").notNull().references(() => crmOpportunities.id, { onDelete: "cascade" }),
  linkedBy: uuid("linked_by").references(() => workspaceUsers.id, { onDelete: "set null" }),
  source: varchar("source", { length: 16 }).notNull().default("manual"), // manual | salesforce
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  pk: primaryKey({ columns: [t.itemId, t.opportunityId] }),
  byOpp: index("item_opportunities_opp_idx").on(t.opportunityId),
}));

// Records in another system a request is tied to: a Salesforce Case it was
// logged from, the return orders (RMAs) on that Case. Shown on the thread
// with a link back. object is the source's API name (Case, ReturnOrder).
export const itemRecords = pgTable("item_records", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  itemId: uuid("item_id").notNull().references(() => items.id, { onDelete: "cascade" }),
  provider: varchar("provider", { length: 16 }).notNull(), // salesforce
  object: varchar("object", { length: 80 }).notNull(),
  recordId: varchar("record_id", { length: 32 }).notNull(),
  label: text("label"),
  url: text("url"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniq: unique("item_records_uniq").on(t.itemId, t.provider, t.recordId),
  byRecord: index("item_records_record_idx").on(t.workspaceId, t.provider, t.recordId),
}));

export type ItemRecord = typeof itemRecords.$inferSelect;

// What Crumb last wrote to the CRM for an item, so an unchanged request is
// never written again (write-back of request links and status).
export const crmWritebacks = pgTable("crm_writebacks", {
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  itemId: uuid("item_id").notNull().references(() => items.id, { onDelete: "cascade" }),
  provider: varchar("provider", { length: 16 }).notNull(),
  externalId: text("external_id"),
  hash: varchar("hash", { length: 64 }).notNull(),
  writtenAt: timestamp("written_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  pk: primaryKey({ columns: [t.itemId, t.provider] }),
}));

// ─── items (feedback) ────────────────────────────────────────
// Submission context the widget captures (items.context). Wire names, since
// it is stored as the widget sent it (after validation).
// Two-way ticket sync settings (workspaces.ticket_sync). Every key is optional;
// lib/ticket-sync-config.ts fills defaults.
// Trackers connected with a token instead of OAuth (Settings > Integrations).
// Secrets are sealed (lib/crypto-at-rest). brokenAt: the tracker refused the
// credential; the card asks for a new one.
export type TrackerConfig = {
  azureDevops?: {
    org: string; pat: string; project: string; type: string;
    // Crumb status → state name, per project. Filled from state categories.
    states?: Record<string, Record<string, string>>;
    brokenAt?: string | null;
  } | null;
  servicenow?: {
    instance: string; user: string; password: string; table: string;
    brokenAt?: string | null;
    // Customer service cases → feedback (lib/integrations/servicenow-csm.ts).
    // query: an encoded query that picks the cases (empty: every case).
    // cursor: the newest sys_updated_on read (UTC, "YYYY-MM-DD HH:MM:SS").
    csm?: { on: boolean; query: string; cursor?: string | null; filed?: number; lastAt?: string | null } | null;
  } | null;
};

// Gainsight NXT (Settings > Integrations > Revenue). Field names differ per
// tenant, so the admin names them. key is sealed. brokenAt: Gainsight refused
// the key; the card asks for a new one.
export type SuccessConfig = {
  gainsight?: {
    baseUrl: string; key: string;
    healthField: string; renewalField: string; riskField: string;
    // Timeline activity type Crumb writes status changes as. Empty: no writes.
    activityType: string;
    // A Gainsight user's email: the Timeline API needs an author.
    author: string;
    brokenAt?: string | null;
    /** The first of the hourly syncs in a row that got no answer. Null once one works. */
    failedAt?: string | null;
    syncedAt?: string | null;
    matched?: number;
  } | null;
};

export type AccountSuccess = {
  gainsight?: {
    companyId: string;
    health: number | null; // 0-100 score, when the field is a number
    healthLabel: string | null; // the field as Gainsight shows it
    renewal: string | null; // ISO date
    risk: string | null;
    syncedAt: string;
  };
  pendo?: {
    visitors30d: number;
    activeDays30d: number;
    events30d: number;
    lastVisit: string | null;
    nps: number | null; // mean of the last 90 days' NPS answers
    syncedAt: string;
  };
};

// The get started guide: the tool picked at each step, and when it was finished.
export type SetupAnswers = {
  feedback?: string;
  revenue?: string;
  work?: string;
  finishedAt?: string;
};

export type TicketSyncConfig = {
  // Move the tracker ticket when the Crumb status changes, per the maps below.
  pushStatus?: boolean;
  // Crumb status → Linear workflow state id, per Linear team id.
  linear?: Record<string, Record<string, string>>;
  // Crumb status → Jira status name, per Jira project key.
  jira?: Record<string, Record<string, string>>;
  // The comment Crumb keeps current on linked tickets.
  evidence?: { enabled?: boolean; fields?: Array<"count" | "arr" | "accounts" | "quotes"> };
  // off: flag "Eng done, not told" (default). tickets_done / release: mark the
  // item shipped (and email customers) when every ticket is done / released.
  autoShip?: "off" | "tickets_done" | "release";
};

export type ItemContext = {
  page_url?: string;
  page_title?: string;
  referrer?: string;
  user_agent?: string;
  viewport?: { w: number; h: number };
  locale?: string;
  app_version?: string;
  // Set by the host app through crumb.setContext: its release channel, the
  // platform a web view runs on, and the device model.
  channel?: "beta" | "production";
  platform?: "ios" | "android" | "web";
  device?: string;
  // OS name + version, from the mobile SDKs and from browsers that give the
  // widget the real one (Chrome, Edge).
  os?: string;
  // Mobile SDKs: when the customer wrote it (a queued report can arrive
  // later), and the client's own id for the submission.
  written_at?: string;
  client_ref?: string;
  // Sent with a voice note. "transcribed": the recording has its words on the
  // request, written before it was sent or after; "recorded": audio only.
  voice?: "recorded" | "transcribed";
  // Bug reports from before item_logs: the page's last few errors.
  errors?: Array<{ t: string; kind: "error" | "console" | "network"; msg: string }>;
};

// One line of what the page logged before the customer wrote in (lib/page-logs).
export type PageLog = {
  t: string;
  kind: "error" | "console" | "network";
  msg: string;
  level?: "log" | "info" | "warn" | "error" | "debug";
  status?: number;
  ms?: number;
  n?: number;
};

export const items = pgTable("items", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  submitterId: uuid("submitter_id").notNull().references(() => accountUsers.id, { onDelete: "restrict" }),
  assigneeId: uuid("assignee_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  // The queue a routing rule (or a teammate) put it in, and when its first
  // reply falls due (that queue's target, else the workspace's). Reminders
  // already sent for this due date: 1 due soon, 2 overdue.
  queueId: uuid("queue_id").references((): AnyPgColumn => queues.id, { onDelete: "set null" }),
  // fix | product | person: where it is now. null: the rules don't say.
  lane: varchar("lane", { length: 8 }),
  replyDueAt: timestamp("reply_due_at", { withTimezone: true }),
  replyReminded: integer("reply_reminded").notNull().default(0),
  // What a teammate told the customer they'd do (lib/promise): write again on
  // a day, or when it ships. Comes back under Waiting on you, then clears.
  promiseDueAt: timestamp("promise_due_at", { withTimezone: true }),
  promiseOnShip: boolean("promise_on_ship").notNull().default(false),
  promiseById: uuid("promise_by_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  initiativeId: uuid("initiative_id").references(() => initiatives.id, { onDelete: "set null" }),
  // Where in the product map this request belongs (a theme or an area).
  productAreaId: uuid("product_area_id").references((): AnyPgColumn => productAreas.id, { onDelete: "set null" }),
  // 'ai' when Crumb AI placed it and nobody confirmed, 'human' otherwise.
  productAreaSource: varchar("product_area_source", { length: 8 }),
  seq: integer("seq").notNull(),
  shortId: varchar("short_id", { length: 32 }).notNull(),
  title: text("title").notNull(),
  body: text("body").notNull().default(""),
  type: varchar("type", { length: 16 }).notNull(), // bug | idea | question | integration
  status: varchar("status", { length: 16 }).notNull().default("open"),
  // Generic external-ticket link. One item → at most one external ticket.
  // external_provider tells us which API to call for re-sync.
  externalProvider:   varchar("external_provider", { length: 16 }), // linear | jira | github
  // The human key shown in the UI (ENG-42, PROJ-7, owner/repo#12).
  externalTicketId:   text("external_ticket_id"),
  // The tracker's stable id (Linear issue UUID, Jira numeric issue id, GitHub
  // issue node id or repository id plus number), so a moved or renamed issue
  // keeps syncing after its human key changes. Null for links made before it
  // was recorded.
  externalTicketUid:  text("external_ticket_uid"),
  externalTicketUrl:  text("external_ticket_url"),
  externalStatus:     text("external_status"),
  externalSyncedAt:   timestamp("external_synced_at", { withTimezone: true }),

  // ── AI auto-triage (feature 3; Cloud-only writes) ────────────
  // Advisory attributes the triage model fills in fire-and-forget at capture.
  // These are SUGGESTIONS shown as badges/chips — they never overwrite the
  // human-owned `type`/`assignee_id`/`status` (a misclassification must not
  // silently re-route). ai_sentiment is -1..1, ai_urgency 0..1.
  aiType:               varchar("ai_type", { length: 16 }),     // bug | idea | question | integration
  aiSeverity:           varchar("ai_severity", { length: 16 }), // low | medium | high | critical
  aiSentiment:          doublePrecision("ai_sentiment"),
  aiUrgency:            doublePrecision("ai_urgency"),
  aiSuggestedAssigneeId: uuid("ai_suggested_assignee_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  aiTriageReason:       text("ai_triage_reason"),
  // One-line vendor-facing summary for inbox scanning. Written by the same
  // triage call; null on self-host (the inbox falls back to a body snippet).
  aiSummary:            text("ai_summary"),
  aiTriagedAt:          timestamp("ai_triaged_at", { withTimezone: true }),
  aiTriageModel:        varchar("ai_triage_model", { length: 64 }),

  // ── Duplicate merge (feature 4) ──────────────────────────────
  // When set, this item is a duplicate folded into merged_into_id (the
  // canonical item). status is flipped to "duplicate" in the same write.
  // Effective ARR/followers for a canonical item are computed over the group
  // {canonical} ∪ {items where merged_into_id = canonical}. Self-FK ⇒ needs
  // the AnyPgColumn return annotation.
  mergedIntoId:           uuid("merged_into_id").references((): AnyPgColumn => items.id, { onDelete: "set null" }),
  mergedAt:               timestamp("merged_at", { withTimezone: true }),
  mergedByWorkspaceUserId: uuid("merged_by_workspace_user_id").references(() => workspaceUsers.id, { onDelete: "set null" }),

  // ── Translation (feature 7; Cloud-only writes) ───────────────
  // detected_lang is a BCP-47-ish code from language detection at capture.
  // When it differs from the workspace language we store a translation so the
  // vendor reads the feedback in their own language without a round-trip.
  detectedLang:    varchar("detected_lang", { length: 8 }),
  titleTranslated: text("title_translated"),
  bodyTranslated:  text("body_translated"),
  translatedAt:    timestamp("translated_at", { withTimezone: true }),

  // ── Inbound source (Autopilot; where this item came from) ────
  // How the item entered Crumb. Native paths leave it null (widget/manual/api).
  // The feedback connectors stamp gong | zendesk | intercom | freshdesk |
  // freshchat, and source_url deep-links back to the originating call/ticket.
  source:    varchar("source", { length: 16 }),
  sourceUrl: text("source_url"),

  // Where a widget submission was written: page, browser, app build. Null for
  // every other path. Capped and secret-redacted in lib/validation.ts.
  context: jsonb("context").$type<ItemContext>(),

  // Values of the workspace's request custom fields, keyed by custom_fields.id.
  customValues: jsonb("custom_values").$type<CustomValues>().notNull().default({}),

  // ── Public idea portal ───────────────────────────────────────
  // null: not on the portal (every request that wasn't posted there).
  // public: shown on /<slug>/ideas. pending: waits for a teammate's approval.
  // rejected: a teammate turned it down; it stays in the inbox only.
  portalState: varchar("portal_state", { length: 12 }),
  // No new comments on the portal while set.
  portalLocked: boolean("portal_locked").notNull().default(false),
  // Posted on a customer's private board: only people at the same account
  // (items.account_id) see it on the portal.
  portalPrivate: boolean("portal_private").notNull().default(false),
  // Moderation score at posting, 0 to 1 (lib/portal/moderation.ts), and why.
  portalFlags: jsonb("portal_flags").$type<string[]>(),

  // Set while a PHI report is open (phi_incidents): title, body and replies
  // are in phi_vault and show a placeholder, and the files can't be opened.
  quarantinedAt: timestamp("quarantined_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniqShort: unique().on(t.workspaceId, t.shortId),
  byWsStatus: index("items_workspace_status_idx").on(t.workspaceId, t.status),
  byAccount: index("items_account_idx").on(t.accountId),
  byProductArea: index("items_product_area_idx").on(t.productAreaId),
  byMergedInto: index("items_merged_into_idx").on(t.mergedIntoId),
  // Tracker webhooks find the linked item by its stable id.
  byExternalTicketUid: index("items_external_ticket_uid_idx").on(t.workspaceId, t.externalProvider, t.externalTicketUid),
  byPortal: index("items_portal_idx").on(t.workspaceId, t.portalState),
  // The reminder sweep reads only requests with a due date.
  byReplyDue: index("items_reply_due_idx").on(t.replyDueAt),
  // The widget lists one person's own requests on every load.
  bySubmitter: index("items_submitter_idx").on(t.submitterId, t.createdAt),
  byInitiative: index("items_initiative_idx").on(t.initiativeId),
  byAssignee: index("items_assignee_idx").on(t.assigneeId),
  byWsCreated: index("items_workspace_created_idx").on(t.workspaceId, t.createdAt),
}));

// ─── item search ─────────────────────────────────────────────
// Everything a person can search a request by, as one lowercased string per
// request. Database triggers keep it current (migration 0101), so app code
// only reads it (lib/search.ts). workspace_id has no foreign key: a trigger can
// still write a row while its workspace is being deleted, and the row goes with
// its request.
export const itemSearch = pgTable("item_search", {
  itemId: uuid("item_id").primaryKey().references(() => items.id, { onDelete: "cascade" }),
  workspaceId: uuid("workspace_id").notNull(),
  text: text("text").notNull(),
}, (t) => ({
  byWorkspace: index("item_search_workspace_idx").on(t.workspaceId),
  byText: index("item_search_text_idx").using("gin", t.text.op("gin_trgm_ops")),
}));

// ─── replies ─────────────────────────────────────────────────
export const replies = pgTable("replies", {
  id: uuid("id").primaryKey().defaultRandom(),
  itemId: uuid("item_id").notNull().references(() => items.id, { onDelete: "cascade" }),
  workspaceUserId: uuid("workspace_user_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  accountUserId: uuid("account_user_id").references(() => accountUsers.id, { onDelete: "set null" }),
  body: text("body").notNull(),
  internal: boolean("internal").notNull().default(false),
  // Inbound reply dedupe: the email's Message-ID for replies that arrived by
  // email, so a provider retry of the same message lands once per item. NULL
  // for replies written any other way.
  inboundMessageId: text("inbound_message_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byItem: index("replies_item_idx").on(t.itemId, t.createdAt),
  byAccountUser: index("replies_account_user_idx").on(t.accountUserId),
  // NULLs are distinct in Postgres, so replies without a Message-ID never collide.
  uniqInboundMessage: uniqueIndex("replies_item_inbound_message_uniq").on(t.itemId, t.inboundMessageId),
}));

// @-mentions on an internal note: one row per (reply, mentioned teammate).
// Written when an internal reply is saved (parsed from the body against the
// workspace's members). Powers the mention notification + the Notifications
// "Mentions" filter. Customer-facing replies don't carry mentions.
export const replyMentions = pgTable("reply_mentions", {
  id: uuid("id").primaryKey().defaultRandom(),
  replyId: uuid("reply_id").notNull().references(() => replies.id, { onDelete: "cascade" }),
  workspaceUserId: uuid("workspace_user_id").notNull().references(() => workspaceUsers.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniq: unique().on(t.replyId, t.workspaceUserId),
  byUser: index("reply_mentions_user_idx").on(t.workspaceUserId),
}));
export type ReplyMention = typeof replyMentions.$inferSelect;

// ─── page logs (console, network and errors sent with a request) ───
// Their own table: up to 120 KB a request, and only the request page reads it.
export const itemLogs = pgTable("item_logs", {
  itemId: uuid("item_id").primaryKey().references(() => items.id, { onDelete: "cascade" }),
  lines: jsonb("lines").$type<PageLog[]>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byAge: index("item_logs_created_idx").on(t.createdAt),
}));

// ─── status events (audit trail for status transitions) ─────
export const statusEvents = pgTable("status_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  itemId: uuid("item_id").notNull().references(() => items.id, { onDelete: "cascade" }),
  fromStatus: varchar("from_status", { length: 16 }),     // null on initial creation
  toStatus: varchar("to_status", { length: 16 }).notNull(),
  // Optional explanation captured for "won't ship" / "set aside" / "duplicate".
  reason: text("reason"),
  // Who owns the decision, when the workspace asks for one (decision log).
  ownerWorkspaceUserId: uuid("owner_workspace_user_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  byWorkspaceUserId: uuid("by_workspace_user_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byItem: index("status_events_item_idx").on(t.itemId, t.at),
}));

// ─── customer notifications (the loop-close ledger) ──────────
// One row per notification actually delivered to a customer about their item —
// a vendor reply or a status change. This is what makes "the loop closed when
// the customer heard the outcome" measurable (Insights loop time) instead of
// inferred from internal status alone. Written best-effort after the provider
// accepts the send; never blocks the action that triggered it.
export const customerNotifications = pgTable("customer_notifications", {
  id: uuid("id").primaryKey().defaultRandom(),
  itemId: uuid("item_id").notNull().references(() => items.id, { onDelete: "cascade" }),
  accountUserId: uuid("account_user_id").notNull().references(() => accountUsers.id, { onDelete: "cascade" }),
  // What the customer was told: 'reply' (vendor answered) or 'status' (state moved).
  kind: varchar("kind", { length: 16 }).notNull(),
  // Delivery channel — 'email' today; account Slack/Teams channels later.
  channel: varchar("channel", { length: 16 }).notNull().default("email"),
  // For kind='status': the status the customer was told about. Lets the loop-time
  // query find "informed of shipped/declined" without re-joining status_events.
  toStatus: varchar("to_status", { length: 16 }),
  sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byItem: index("customer_notifications_item_idx").on(t.itemId, t.sentAt),
  byAccountUser: index("customer_notifications_account_user_idx").on(t.accountUserId),
}));

// ─── mass notices ────────────────────────────────────────────
// One notice tells many customers that a request moved (usually Shipped). The
// recipients are written once, when the notice is made (one INSERT ... SELECT,
// so 50k people is one statement), then the notices cron sends them in
// batches under the workspace's rate. Channel 'email' sends Crumb's own status
// email in each person's language; 'braze' and 'sfmc' hand each person to that
// tool as an event and send nothing themselves.
export type NoticeConfig = {
  // Emails (or handoffs) per minute. Default 600.
  perMinute?: number;
  braze?: { restUrl: string; apiKey: string; eventName: string } | null;
  sfmc?: { subdomain: string; clientId: string; clientSecret: string; eventKey: string; accountId?: string | null } | null;
};

export const notices = pgTable("notices", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  itemId: uuid("item_id").notNull().references(() => items.id, { onDelete: "cascade" }),
  toStatus: varchar("to_status", { length: 16 }).notNull(),
  // Optional words from the team, shown on a card under the status line.
  message: text("message"),
  // 'requesters': everyone who asked (this request and those merged into it).
  // 'accounts': everyone at those requesters' accounts too.
  audience: varchar("audience", { length: 16 }).notNull().default("requesters"),
  channel: varchar("channel", { length: 16 }).notNull().default("email"),
  // queued → sending → done; or cancelled.
  state: varchar("state", { length: 16 }).notNull().default("queued"),
  total: integer("total").notNull().default(0),
  sent: integer("sent").notNull().default(0),
  skipped: integer("skipped").notNull().default(0),
  failed: integer("failed").notNull().default(0),
  lastError: text("last_error"),
  createdBy: uuid("created_by").references(() => workspaceUsers.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (t) => ({
  byWs: index("notices_workspace_idx").on(t.workspaceId, t.createdAt),
}));

export type Notice = typeof notices.$inferSelect;

export const noticeRecipients = pgTable("notice_recipients", {
  noticeId: uuid("notice_id").notNull().references(() => notices.id, { onDelete: "cascade" }),
  accountUserId: uuid("account_user_id").notNull().references(() => accountUsers.id, { onDelete: "cascade" }),
  // Their own request in the group, if they asked. NULL: told about the notice's item.
  ownItemId: uuid("own_item_id").references(() => items.id, { onDelete: "set null" }),
  lang: varchar("lang", { length: 8 }).notNull().default("en"),
  // pending → sent | skipped | failed
  state: varchar("state", { length: 12 }).notNull().default("pending"),
  note: text("note"),
  doneAt: timestamp("done_at", { withTimezone: true }),
}, (t) => ({
  pk: primaryKey({ columns: [t.noticeId, t.accountUserId] }),
  pending: index("notice_recipients_pending_idx").on(t.noticeId, t.state),
}));

// ─── initiatives (vendor-only grouping for items) ────────────
// Manual buckets the vendor uses to roll up themed asks ("User Management",
// "Reporting"). Items belong to 0 or 1 initiative. Vendor-internal — not
// surfaced through the widget. The AI clustering phase later will suggest
// initiative membership for new items.
export const initiatives = pgTable("initiatives", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  seq: integer("seq").notNull(),
  shortId: varchar("short_id", { length: 16 }).notNull(),
  name: text("name").notNull(),
  // Customer-facing: the public roadmap serves it and it seeds the changelog
  // draft on ship. Team-only context goes in internal_notes, which must never
  // be selected by a customer-facing route or email.
  description: text("description"),
  internalNotes: text("internal_notes"),
  status: varchar("status", { length: 16 }).notNull().default("open"), // open | in_progress | shipped | parked
  color: varchar("color", { length: 16 }),
  // Public roadmap placement. null = not on the public roadmap; otherwise the
  // Now/Next/Later column. is_public gates customer visibility in the widget.
  roadmapColumn: varchar("roadmap_column", { length: 8 }), // null | now | next | later
  // Manual sort position within a board column (lower = higher up). Set by
  // drag-to-reorder on the Initiatives board.
  roadmapOrder: integer("roadmap_order").notNull().default(0),
  isPublic: boolean("is_public").notNull().default(false),
  // Timeline placement: the quarter it's aimed at ("2027-Q1") and how sure
  // the team is (high | medium | low). Both optional and customer-facing.
  targetQuarter: varchar("target_quarter", { length: 7 }),
  // The day the team aims for. Team only: customers see its quarter.
  targetDate: timestamp("target_date", { withTimezone: true }),
  confidence: varchar("confidence", { length: 8 }),
  // Usage-event names whose adoption this initiative drives. When set and the
  // initiative ships, the detail page measures pre/post adoption of these
  // events (usage analytics). null = no impact tracking.
  trackedEventNames: text("tracked_event_names").array(),
  ownerWorkspaceUserId: uuid("owner_workspace_user_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniqShort: unique().on(t.workspaceId, t.shortId),
  byWs: index("initiatives_workspace_idx").on(t.workspaceId),
}));

// ─── initiative suggestions (AI clustering) ──────────────────
// One row per AI-generated guess "item X belongs to initiative Y". Lives
// alongside items rather than replacing item.initiative_id — the vendor
// still owns the final say. UI shows pending suggestions inline; accept
// writes the FK on items and flips status to "accepted"; dismiss leaves
// the FK alone and flips to "dismissed". We keep a history per item so a
// later model rerun can supersede an earlier dismissal.
//
// Cloud-only feature; self-host never writes rows here. Confidence is the
// model's self-rated 0-1 score; reason is a one-line rationale shown on
// hover to build trust.
export const initiativeSuggestions = pgTable("initiative_suggestions", {
  id: uuid("id").primaryKey().defaultRandom(),
  itemId: uuid("item_id").notNull().references(() => items.id, { onDelete: "cascade" }),
  initiativeId: uuid("initiative_id").notNull().references(() => initiatives.id, { onDelete: "cascade" }),
  confidence: doublePrecision("confidence").notNull(),
  reason: text("reason"),
  status: varchar("status", { length: 16 }).notNull().default("pending"), // pending | accepted | dismissed
  model: varchar("model", { length: 64 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
}, (t) => ({
  byItemStatus: index("init_sugg_item_status_idx").on(t.itemId, t.status),
  byInitiativeStatus: index("init_sugg_initiative_status_idx").on(t.initiativeId, t.status),
}));

// ─── item tickets (many tickets per item, many items per ticket) ───
// One row per link between an item and a tracker ticket. The same ticket can
// link to many items (one row each) and an item to many tickets. The legacy
// items.external_* columns stay as a rolled-up cache of these rows (the
// least-finished ticket), so the inbox, loop and notify code keep reading one
// status per item. lib/item-tickets.ts owns both writes.
export const itemTickets = pgTable("item_tickets", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  itemId: uuid("item_id").notNull().references(() => items.id, { onDelete: "cascade" }),
  provider: varchar("provider", { length: 16 }).notNull(), // linear | jira | github
  // The key people see (ENG-42, PROJ-7, owner/repo#12) and the tracker's
  // stable id (see items.external_ticket_uid).
  ticketKey: text("ticket_key").notNull(),
  ticketUid: text("ticket_uid"),
  url: text("url"),
  status: text("status"),
  // todo | doing | done, from Linear's state type or Jira's status category
  // when the tracker sends it; null falls back to the status name.
  statusCategory: varchar("status_category", { length: 8 }),
  // Linear project (or Jira project key) and the release it ships in: Linear
  // cycle or project milestone, Jira fix version(s). Display only.
  project: text("project"),
  release: text("release"),
  releasedAt: timestamp("released_at", { withTimezone: true }),
  // The evidence comment Crumb keeps current on the ticket, and a hash of
  // what it last wrote, so an unchanged rollup never re-posts.
  evidenceCommentId: text("evidence_comment_id"),
  evidenceHash: varchar("evidence_hash", { length: 64 }),
  // When the tracker last moved the status (not its last write).
  syncedAt: timestamp("synced_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniqItemTicket: unique("item_tickets_item_ticket_uniq").on(t.itemId, t.provider, t.ticketKey),
  byItem: index("item_tickets_item_idx").on(t.itemId),
  byUid: index("item_tickets_uid_idx").on(t.workspaceId, t.provider, t.ticketUid),
  byKey: index("item_tickets_key_idx").on(t.workspaceId, t.provider, t.ticketKey),
}));

// ─── ticket suggestions (AI-drafted external tickets) ───────
// One row per AI draft for an external ticket (Linear / Jira / GitHub).
// Persisted so vendors can compare draft vs. accepted, and so a later
// model rerun can supersede an earlier dismissal. Cloud-only writes.
//
// provider_target snapshots which team / project / repo the draft was
// aimed at — if the workspace default changes between draft and accept,
// we still create the ticket where the AI thought it would land.
export const ticketSuggestions = pgTable("ticket_suggestions", {
  id: uuid("id").primaryKey().defaultRandom(),
  itemId: uuid("item_id").notNull().references(() => items.id, { onDelete: "cascade" }),
  provider: varchar("provider", { length: 16 }).notNull(), // linear | jira | github
  draftTitle: text("draft_title").notNull(),
  draftBody: text("draft_body").notNull().default(""),
  draftLabels: text("draft_labels").array(),
  providerTarget: text("provider_target"),
  confidence: doublePrecision("confidence").notNull(),
  reason: text("reason"),
  status: varchar("status", { length: 16 }).notNull().default("pending"), // pending | accepted | dismissed
  model: varchar("model", { length: 64 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
}, (t) => ({
  byItemStatus: index("ticket_sugg_item_status_idx").on(t.itemId, t.status),
}));

// ─── item embeddings (pgvector; semantic dedup + search) ─────
// One row per item, kept in a side table so the heavy vector column never
// bloats item row scans. Written fire-and-forget at capture (and on edit)
// by the Cloud-only embeddings path; self-host leaves this empty.
//
// The HNSW cosine index is created by raw SQL in the migration (drizzle-kit
// can't express it). model+dim are stored per row so a model change is
// detectable — a re-embed job re-generates rows where model != the configured
// model. content_hash (sha256 of title+body) lets us skip re-embedding when
// the text is unchanged.
export const itemEmbeddings = pgTable("item_embeddings", {
  itemId: uuid("item_id").primaryKey().references(() => items.id, { onDelete: "cascade" }),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  embedding: vector1024("embedding").notNull(),
  model: varchar("model", { length: 64 }).notNull(),
  dim: integer("dim").notNull().default(VECTOR_DIM),
  contentHash: varchar("content_hash", { length: 64 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWorkspace: index("item_embeddings_ws_idx").on(t.workspaceId),
}));

// ─── dedupe suggestions (AI duplicate detection; feature 4) ──
// One row per "item_id looks like a duplicate of candidate_item_id", produced
// from pgvector similarity at capture. Mirrors the initiative/ticket suggestion
// lifecycle (pending → accepted/dismissed). Accept performs the smart merge
// (item_id is folded into candidate_item_id). Cloud-only writes (needs
// embeddings); on self-host nothing populates it.
export const dedupeSuggestions = pgTable("dedupe_suggestions", {
  id: uuid("id").primaryKey().defaultRandom(),
  itemId: uuid("item_id").notNull().references(() => items.id, { onDelete: "cascade" }), // the likely duplicate
  candidateItemId: uuid("candidate_item_id").notNull().references(() => items.id, { onDelete: "cascade" }), // the canonical match
  similarity: doublePrecision("similarity").notNull(),
  status: varchar("status", { length: 16 }).notNull().default("pending"), // pending | accepted | dismissed
  model: varchar("model", { length: 64 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
}, (t) => ({
  byItemStatus: index("dedupe_sugg_item_status_idx").on(t.itemId, t.status),
}));

export type DedupeSuggestion = typeof dedupeSuggestions.$inferSelect;
export type NewDedupeSuggestion = typeof dedupeSuggestions.$inferInsert;

// ─── inbound captures (meet-customers-where-they-are; pending triage) ──
// A piece of feedback arriving from an external channel (a forwarded email, a
// Slack message, a browser/email extension) that hasn't been mapped to a
// customer yet. It lands here PENDING — items.account_id/submitter_id are NOT
// NULL, so a capture can't be an item until a vendor confirms the account
// (accept routes through composeItem, which upserts account+submitter). An AI
// account suggester (Cloud-only) pre-fills suggested_account_id; self-host
// leaves it null for manual mapping.
export const inboundCaptures = pgTable("inbound_captures", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  source: varchar("source", { length: 16 }).notNull(), // email | slack | extension | gong | zendesk | intercom | freshdesk | freshchat
  fromEmail: text("from_email"),
  fromName: text("from_name"),
  subject: text("subject"),
  body: text("body").notNull().default(""),
  suggestedAccountId: uuid("suggested_account_id").references(() => accounts.id, { onDelete: "set null" }),
  suggestedAccountName: text("suggested_account_name"),
  suggestedConfidence: doublePrecision("suggested_confidence"),
  status: varchar("status", { length: 16 }).notNull().default("pending"), // pending | accepted | dismissed
  createdItemId: uuid("created_item_id").references(() => items.id, { onDelete: "set null" }),
  rawMeta: text("raw_meta"), // JSON string of the provider payload (message_id, etc.)
  // ── Autopilot: idempotency + the "new & relevant" gate's verdict ──────
  // external_id is the provider's record id (ticket/call/conversation). A unique
  // (workspace, source, external_id) guarantees a re-sync never re-ingests the
  // same record. duplicate_of_item_id + similarity hold the capture-stage dedup
  // match (see lib/ai/dedup.findDuplicatesForVector); relevance_score is the
  // extraction gate's 0..1 confidence that this is real product feedback.
  externalId: text("external_id"),
  duplicateOfItemId: uuid("duplicate_of_item_id").references(() => items.id, { onDelete: "set null" }),
  duplicateSimilarity: doublePrecision("duplicate_similarity"),
  relevanceScore: doublePrecision("relevance_score"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decidedByWorkspaceUserId: uuid("decided_by_workspace_user_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
}, (t) => ({
  byWsStatus: index("inbound_captures_ws_status_idx").on(t.workspaceId, t.status, t.createdAt),
  uniqExternal: unique("inbound_captures_external_uniq").on(t.workspaceId, t.source, t.externalId),
}));

export type InboundCapture = typeof inboundCaptures.$inferSelect;
export type NewInboundCapture = typeof inboundCaptures.$inferInsert;

// ─── integration connections (inbound feedback connectors; Autopilot) ──
// One row per workspace × pulled-feedback provider (Gong, Zendesk, Intercom,
// Freshdesk, Freshchat). Distinct from the outbound OAuth tokens stored as
// columns on `workspaces` (Linear/Jira/HubSpot/etc.): each inbound provider
// carries its own config shape (subdomain, region base URL, domain) and an
// independent sync cursor, so a generic table beats ~10 columns per provider.
// access_token / refresh_token are SEALED at rest (lib/crypto-at-rest), like the
// workspace tokens. sync_cursor is provider-defined (an ISO timestamp, an
// incremental-export token, etc.) and advanced after each successful pull.
export const integrationConnections = pgTable("integration_connections", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  provider: varchar("provider", { length: 16 }).notNull(), // gong | zendesk | intercom | freshdesk | freshchat
  accessToken: text("access_token"),   // sealed
  refreshToken: text("refresh_token"), // sealed
  tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
  config: jsonb("config"), // { subdomain, baseUrl, domain, region, ... } — provider-specific, non-secret
  syncCursor: text("sync_cursor"),
  lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
  status: varchar("status", { length: 16 }).notNull().default("active"), // active | paused | error
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniqProvider: unique("integration_connections_ws_provider_uniq").on(t.workspaceId, t.provider),
  byStatus: index("integration_connections_status_idx").on(t.status),
}));

export type IntegrationConnection = typeof integrationConnections.$inferSelect;
export type NewIntegrationConnection = typeof integrationConnections.$inferInsert;

// ─── product analytics cohorts (PostHog, Amplitude) ──────────
// A workspace's product analytics tool, for its behavioral cohorts: who used
// a feature, who churned from it. Separate from integration_connections so
// the feedback sync never treats it as a source of requests.
export const analyticsConnections = pgTable("analytics_connections", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  provider: varchar("provider", { length: 16 }).notNull(), // posthog | amplitude
  // Non-secret: PostHog { host, projectId }, Amplitude { region }.
  config: jsonb("config").notNull().default({}),
  // Sealed: the PostHog personal API key, or Amplitude's "apiKey:secretKey".
  secret: text("secret").notNull(),
  lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniqProvider: unique("analytics_connections_ws_provider_uniq").on(t.workspaceId, t.provider),
}));

// One cohort in the tool. Only `selected` ones are pulled (Amplitude counts
// each download against a monthly quota) and offered as a filter.
export const cohorts = pgTable("cohorts", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  connectionId: uuid("connection_id").notNull().references(() => analyticsConnections.id, { onDelete: "cascade" }),
  externalId: varchar("external_id", { length: 64 }).notNull(),
  name: varchar("name", { length: 200 }).notNull(),
  // People in the cohort per the tool, and how many of them Crumb knows by email.
  size: integer("size"),
  matched: integer("matched").notNull().default(0),
  selected: boolean("selected").notNull().default(false),
  syncedAt: timestamp("synced_at", { withTimezone: true }),
  error: text("error"),
}, (t) => ({
  uniqExternal: unique("cohorts_connection_external_uniq").on(t.connectionId, t.externalId),
  byWorkspace: index("cohorts_workspace_idx").on(t.workspaceId),
}));

// Requesters (account_users) in a cohort, matched by email.
export const cohortMembers = pgTable("cohort_members", {
  cohortId: uuid("cohort_id").notNull().references(() => cohorts.id, { onDelete: "cascade" }),
  accountUserId: uuid("account_user_id").notNull().references(() => accountUsers.id, { onDelete: "cascade" }),
}, (t) => ({
  pk: primaryKey({ columns: [t.cohortId, t.accountUserId] }),
  byUser: index("cohort_members_user_idx").on(t.accountUserId),
}));

export type AnalyticsConnection = typeof analyticsConnections.$inferSelect;
export type Cohort = typeof cohorts.$inferSelect;

// ─── product map (themes → areas) ─────────────────────────────
// The workspace's map of its own product: themes at the top (parent_id null),
// areas under them. Built from a repo scan, a pasted outline, or by hand.
// Requests point at one node through items.product_area_id.
export const productAreas = pgTable("product_areas", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  parentId: uuid("parent_id").references((): AnyPgColumn => productAreas.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 80 }).notNull(),
  // Order among siblings, lower first.
  position: integer("position").notNull().default(0),
  // Where the node came from: manual | scan | import.
  source: varchar("source", { length: 8 }).notNull().default("manual"),
  // Repo paths the scan used as evidence, so a human can check the AI.
  evidence: text("evidence").array(),
  // The teammate who answers for this theme or area. Unset when they leave.
  ownerWorkspaceUserId: uuid("owner_workspace_user_id").references((): AnyPgColumn => workspaceUsers.id, { onDelete: "set null" }),
  // The product line this node belongs to. Usually set on a theme; an area
  // without its own line takes its theme's (SQL: crumb_area_line).
  productLineId: uuid("product_line_id").references((): AnyPgColumn => productLines.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWs: index("product_areas_workspace_idx").on(t.workspaceId, t.parentId),
}));

// ─── product lines ───────────────────────────────────────────
// A workspace that sells several products groups its product map themes
// into lines ("Payments", "Mobile POS"). Requests belong to a line through
// their product area. The portfolio view compares lines side by side.
export const productLines = pgTable("product_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 60 }).notNull(),
  ownerWorkspaceUserId: uuid("owner_workspace_user_id").references((): AnyPgColumn => workspaceUsers.id, { onDelete: "set null" }),
  position: integer("position").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniqName: unique("product_lines_ws_name_uniq").on(t.workspaceId, t.name),
}));
export type ProductLine = typeof productLines.$inferSelect;

export type ProductArea = typeof productAreas.$inferSelect;

// ─── tags (auto-categorize; Autopilot) ──────────────────────────
// Freeform labels for theming/triage. Auto-applied by the extraction gate on
// inbound capture (Cloud) and editable by hand. Many-to-many with items via
// item_tags. Distinct from the fixed `type` enum and from `initiatives` (which
// are owned, status-bearing roadmap groupings).
export const tags = pgTable("tags", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 64 }).notNull(),
  color: varchar("color", { length: 16 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniqName: unique("tags_ws_name_uniq").on(t.workspaceId, t.name),
}));

export const itemTags = pgTable("item_tags", {
  itemId: uuid("item_id").notNull().references(() => items.id, { onDelete: "cascade" }),
  tagId: uuid("tag_id").notNull().references(() => tags.id, { onDelete: "cascade" }),
  // 'ai' when applied by the auto-categorize gate, 'human' when set in the UI —
  // so an AI tag can be shown as a suggestion-style chip distinct from a curated one.
  source: varchar("source", { length: 8 }).notNull().default("human"), // ai | human
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  pk: primaryKey({ columns: [t.itemId, t.tagId] }),
  byTag: index("item_tags_tag_idx").on(t.tagId),
}));

export type Tag = typeof tags.$inferSelect;
export type NewTag = typeof tags.$inferInsert;
export type ItemTag = typeof itemTags.$inferSelect;

// ─── changelog entries (announce-shipped; closes the open loop) ──
// A published release note. Auto-drafted when an initiative moves to "shipped"
// (lib/changelog), then everyone who asked is notified once via the existing
// customer_notifications ledger + email. Surfaced in the dashboard /changelog
// and the widget "What's new" tab; is_public also exposes it on the roadmap API.
export const changelogEntries = pgTable("changelog_entries", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  initiativeId: uuid("initiative_id").references(() => initiatives.id, { onDelete: "set null" }),
  title: text("title").notNull(),
  body: text("body").notNull().default(""),
  isPublic: boolean("is_public").notNull().default(true),
  // Release metadata: an optional version ("2.4.0") and links shown under the
  // entry, in its feeds and the widget (the PR, the docs page, ...).
  version: varchar("version", { length: 40 }),
  links: jsonb("links").$type<ChangelogLink[]>().notNull().default(sql`'[]'::jsonb`),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  createdByWorkspaceUserId: uuid("created_by_workspace_user_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWorkspace: index("changelog_entries_workspace_idx").on(t.workspaceId, t.publishedAt),
}));

export type ChangelogLink = { label: string; url: string };
export type ChangelogEntry = typeof changelogEntries.$inferSelect;
export type NewChangelogEntry = typeof changelogEntries.$inferInsert;

// ─── replay sessions (rrweb session record) ──────────────────
// One row per distinct customer session inside the widget. Created by the
// recorder's first chunk, or by a submit carrying the session token that
// lands before that chunk (then already linked; linkReplaySession in
// lib/replay/ingest.ts). Linked to a feedback item only if the customer
// submits one before the session ends.
//
// Hard caps prevent storage blow-up: max 10 MB / 5000 events / 30 min.
// Enforced both client-side (recorder stops itself) and server-side (the
// ingest endpoint returns 413).
//
// Cloud-only at the product level; the table exists on self-host but
// nothing writes to it unless the storage provider + tier are configured.
export const replaySessions = pgTable("replay_sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  // Optional — anonymous visitors don't have an accountUser yet at session start.
  accountUserId: uuid("account_user_id").references(() => accountUsers.id, { onDelete: "set null" }),
  // High-entropy random; the widget keeps this in sessionStorage so reloads
  // continue the same session. Used to look up the row at chunk time.
  sessionToken: varchar("session_token", { length: 64 }).notNull().unique(),
  // Set on item submit if the widget POSTed a session_token. ON DELETE
  // CASCADE so removing an item also drops its replay.
  itemId: uuid("item_id").references(() => items.id, { onDelete: "cascade" }),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  pageUrl: text("page_url"),
  userAgent: text("user_agent"),
  viewportW: integer("viewport_w"),
  viewportH: integer("viewport_h"),
  // Physical screen size (vs. the layout viewport above) — helps tell a
  // zoomed/small-window session from a genuinely small device.
  screenW: integer("screen_w"),
  screenH: integer("screen_h"),
  // Session context, derived server-side on the first chunk. callerIp comes
  // from the request (x-forwarded-for); geo is read from proxy headers when
  // present (Cloudflare / Vercel) — null when none. device/browser/os are
  // parsed from userAgent (lib/replay/ua.ts).
  callerIp: text("caller_ip"),
  geoCountry: varchar("geo_country", { length: 2 }),
  geoCity: text("geo_city"),
  deviceType: varchar("device_type", { length: 16 }),
  browserName: varchar("browser_name", { length: 32 }),
  browserVersion: varchar("browser_version", { length: 32 }),
  osName: varchar("os_name", { length: 32 }),
  osVersion: varchar("os_version", { length: 32 }),
  // Running totals — updated on each chunk insert. The server enforces
  // the caps against these.
  eventCount: integer("event_count").notNull().default(0),
  sizeBytes: integer("size_bytes").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWorkspace: index("replay_sessions_workspace_idx").on(t.workspaceId),
  byItem: index("replay_sessions_item_idx").on(t.itemId),
}));

// One row per uploaded chunk. The bytes themselves live in the storage
// provider (local disk / future S3); storage_key is the opaque pointer.
export const replayChunks = pgTable("replay_chunks", {
  id: uuid("id").primaryKey().defaultRandom(),
  sessionId: uuid("session_id").notNull().references(() => replaySessions.id, { onDelete: "cascade" }),
  sequence: integer("sequence").notNull(),
  storageKey: text("storage_key").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  eventCount: integer("event_count").notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
  endedAt: timestamp("ended_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniqSeq: unique().on(t.sessionId, t.sequence),
}));

// ─── replay summaries (AI; feature 8) ────────────────────────
// One row per session that's been summarized on-demand. highlights are short
// human-readable beats ("hunted for Export for 40s"); summary is a paragraph.
// Cloud-only writes; requires session_record + ai.
export const replaySummaries = pgTable("replay_summaries", {
  sessionId: uuid("session_id").primaryKey().references(() => replaySessions.id, { onDelete: "cascade" }),
  summary: text("summary").notNull(),
  highlights: text("highlights").array(),
  model: varchar("model", { length: 64 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── usage events (product analytics) ────────────────────────
// One row per `crumb.track(name, props)` call from the widget. Powers the
// usage signals on accounts, the churn "went inactive" signal, the thread
// breadcrumb, initiative adoption, and the AI usage-query interface.
//
// This is the one genuinely high-cardinality table — a monthly count cap
// (lib/usage.ts) and a retention sweep keep it bounded. accountId/accountUserId
// resolve from the widget's identity (JWT or trusted email), like items.
export const usageEvents = pgTable("usage_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  // Nullable until identity resolves; in practice always set on Cloud (JWT
  // required). ON DELETE CASCADE so removing an account drops its events.
  accountId: uuid("account_id").references(() => accounts.id, { onDelete: "cascade" }),
  accountUserId: uuid("account_user_id").references(() => accountUsers.id, { onDelete: "set null" }),
  name: varchar("name", { length: 64 }).notNull(),
  props: jsonb("props").notNull().default({}),
  ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
  // Ties to replay_sessions.session_token when a recording was active — no FK
  // (replay is Cloud+plan-gated and often off).
  sessionToken: varchar("session_token", { length: 64 }),
  pageUrl: text("page_url"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWorkspaceTs: index("usage_events_workspace_ts_idx").on(t.workspaceId, t.ts),
  byAccountTs: index("usage_events_account_ts_idx").on(t.accountId, t.ts),
  byWorkspaceNameTs: index("usage_events_workspace_name_ts_idx").on(t.workspaceId, t.name, t.ts),
  // eventsBefore() (thread usage breadcrumb) filters by account_user_id and
  // orders by ts desc; without this it seq-scans the whole events table on
  // every thread open. (account_user_id, ts) makes it a bounded backward scan.
  byAccountUserTs: index("usage_events_account_user_ts_idx").on(t.accountUserId, t.ts),
}));

// ─── auth: magic tokens (single-use) ─────────────────────────
export const magicTokens = pgTable("magic_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  workspaceUserId: uuid("workspace_user_id").notNull().references(() => workspaceUsers.id, { onDelete: "cascade" }),
  token: varchar("token", { length: 64 }).notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── auth: sessions (renewable, cookie-bound) ────────────────
export const sessions = pgTable("sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  workspaceUserId: uuid("workspace_user_id").notNull().references(() => workspaceUsers.id, { onDelete: "cascade" }),
  tokenHash: varchar("token_hash", { length: 128 }).notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byUser: index("sessions_user_idx").on(t.workspaceUserId, t.expiresAt),
}));

// ─── first-run setup tokens (gate /onboard) ──────────────────
// Pre-workspace, single-use links that authorize the one-time onboarding
// screen. Minted by the @crumb/db CLI (`setup-link`) on the host; validated
// and consumed by the /onboard page + bootstrap action. No workspace/user
// FKs because neither exists yet at first run.
export const setupTokens = pgTable("setup_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  token: varchar("token", { length: 64 }).notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── self-serve signup tokens (Cloud; gate /signup → workspace) ──
// A pending, email-verified self-serve signup. Unlike setupTokens (operator-
// minted, no payload), this carries the workspace + admin details the visitor
// entered, so the workspace is NOT created until they click the verify link —
// a fake/unverified email can never mint a workspace. Single-use + short TTL,
// mirroring magicTokens. Cloud-only in practice (the /signup route only ships
// in the cloud edition), but the table exists everywhere. `ip` is kept solely
// for the per-window abuse throttle in the signup action.
export const pendingSignups = pgTable("pending_signups", {
  id: uuid("id").primaryKey().defaultRandom(),
  token: varchar("token", { length: 64 }).notNull().unique(),
  workspaceName: text("workspace_name").notNull(),
  slug: varchar("slug", { length: 64 }).notNull(),
  adminName: text("admin_name").notNull(),
  adminEmail: text("admin_email").notNull(),
  ip: text("ip"),
  // Attribution for the growth scoreboard (lib/signup-source). Copied onto the
  // workspace when the link is confirmed.
  source: text("source"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byEmailCreated: index("pending_signups_email_created_idx").on(t.adminEmail, t.createdAt),
  byIpCreated: index("pending_signups_ip_created_idx").on(t.ip, t.createdAt),
}));

export type PendingSignup = typeof pendingSignups.$inferSelect;

// ─── relations (for joins) ───────────────────────────────────
export const itemsRelations = relations(items, ({ one, many }) => ({
  account: one(accounts, { fields: [items.accountId], references: [accounts.id] }),
  submitter: one(accountUsers, { fields: [items.submitterId], references: [accountUsers.id] }),
  assignee: one(workspaceUsers, { fields: [items.assigneeId], references: [workspaceUsers.id] }),
  initiative: one(initiatives, { fields: [items.initiativeId], references: [initiatives.id] }),
  replies: many(replies),
}));

// ─── roadmap views (roadmaps per audience) ───────────────────
// A private roadmap link for one audience: a customer, a partner, the board.
// Whoever has the link sees it; the token is the only key. account_id marks
// the initiatives that account asked for. include_unpublished also shows
// scheduled initiatives that aren't on the public roadmap. Revoking keeps the
// row so the link answers "no longer shared".
export const roadmapViews = pgTable("roadmap_views", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  token: varchar("token", { length: 64 }).notNull().unique(),
  accountId: uuid("account_id").references(() => accounts.id, { onDelete: "set null" }),
  includeUnpublished: boolean("include_unpublished").notNull().default(false),
  createdByWorkspaceUserId: uuid("created_by_workspace_user_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  lastViewedAt: timestamp("last_viewed_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWs: index("roadmap_views_workspace_idx").on(t.workspaceId),
}));
export type RoadmapView = typeof roadmapViews.$inferSelect;

// AI summaries of what customers asked about one account, initiative or
// product area, with the request ids each point rests on. One row per target;
// a refresh replaces it.
export type AiSummaryBody = {
  summary: string;
  points: Array<{ text: string; cites: string[] }>;
  // Hash of the requests it was written from (lib/summaries), to tell when it is out of date.
  inputs?: string;
};
export const aiSummaries = pgTable("ai_summaries", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  // "account" | "initiative" | "area"
  targetType: varchar("target_type", { length: 16 }).notNull(),
  targetId: uuid("target_id").notNull(),
  body: jsonb("body").$type<AiSummaryBody>().notNull(),
  itemCount: integer("item_count").notNull().default(0),
  createdByWorkspaceUserId: uuid("created_by_workspace_user_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  target: uniqueIndex("ai_summaries_target_idx").on(t.workspaceId, t.targetType, t.targetId),
}));
export type AiSummary = typeof aiSummaries.$inferSelect;

export const initiativesRelations = relations(initiatives, ({ one, many }) => ({
  workspace: one(workspaces, { fields: [initiatives.workspaceId], references: [workspaces.id] }),
  owner: one(workspaceUsers, { fields: [initiatives.ownerWorkspaceUserId], references: [workspaceUsers.id] }),
  items: many(items),
}));

export const repliesRelations = relations(replies, ({ one }) => ({
  item: one(items, { fields: [replies.itemId], references: [items.id] }),
  workspaceUser: one(workspaceUsers, { fields: [replies.workspaceUserId], references: [workspaceUsers.id] }),
  accountUser: one(accountUsers, { fields: [replies.accountUserId], references: [accountUsers.id] }),
}));

export const accountsRelations = relations(accounts, ({ many }) => ({
  items: many(items),
  users: many(accountUsers),
}));

export const accountUsersRelations = relations(accountUsers, ({ one }) => ({
  account: one(accounts, { fields: [accountUsers.accountId], references: [accounts.id] }),
}));

// Attachments — one row per uploaded file. v1 only attaches to replies;
// the customer's initial submission lives in items.body without files.
//
// reply_id is nullable to allow a two-phase upload flow: the client uploads
// the file first (creates a row with reply_id=NULL), then submits the
// reply along with the attachment id, which the reply handler links by
// setting reply_id. Orphans (uploaded but never linked) are tolerated in
// v1; a periodic cleanup of unlinked rows older than 1h is a follow-up.
//
// Uploader is exactly one of workspace_user_id (vendor) or account_user_id
// (customer); never both. The storage key is opaque to the schema —
// resolved by the storage provider at download time.
export const attachments = pgTable("attachments", {
  id: uuid("id").primaryKey().defaultRandom(),
  replyId: uuid("reply_id").references(() => replies.id, { onDelete: "cascade" }),
  // Set while the file waits on an emailed capture; moves to reply_id when a
  // teammate makes it a request (lib/items/create).
  captureId: uuid("capture_id").references(() => inboundCaptures.id, { onDelete: "cascade" }),
  filename: text("filename").notNull(),
  contentType: varchar("content_type", { length: 128 }).notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  storageKey: text("storage_key").notNull(),
  uploadedByWorkspaceUserId: uuid("uploaded_by_workspace_user_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  uploadedByAccountUserId: uuid("uploaded_by_account_user_id").references(() => accountUsers.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  // Thread load fetches attachments by the reply ids it just read
  // (inArray(reply_id, …)); without this it's a seq scan that grows with the
  // workspace's total attachment count, not the thread's.
  byReply: index("attachments_reply_idx").on(t.replyId),
  byCapture: index("attachments_capture_idx").on(t.captureId),
}));

export type Item = typeof items.$inferSelect;
export type NewItem = typeof items.$inferInsert;
export type Reply = typeof replies.$inferSelect;
export type Attachment = typeof attachments.$inferSelect;
export type Account = typeof accounts.$inferSelect;
export type AccountUser = typeof accountUsers.$inferSelect;
export type WorkspaceUser = typeof workspaceUsers.$inferSelect;
export type Workspace = typeof workspaces.$inferSelect;
export type NotificationPreferences = typeof notificationPreferences.$inferSelect;
export type Initiative = typeof initiatives.$inferSelect;
export type NewInitiative = typeof initiatives.$inferInsert;
export type InitiativeSuggestion = typeof initiativeSuggestions.$inferSelect;
export type NewInitiativeSuggestion = typeof initiativeSuggestions.$inferInsert;
export type ItemTicket = typeof itemTickets.$inferSelect;
export type NewItemTicket = typeof itemTickets.$inferInsert;
export type TicketSuggestion = typeof ticketSuggestions.$inferSelect;
export type NewTicketSuggestion = typeof ticketSuggestions.$inferInsert;
export type ReplaySession = typeof replaySessions.$inferSelect;
export type NewReplaySession = typeof replaySessions.$inferInsert;
export type ReplayChunk = typeof replayChunks.$inferSelect;
export type NewReplayChunk = typeof replayChunks.$inferInsert;

// ─── storage blobs (Postgres-backed blob store) ──────────────
// Interim object store for Cloud: attachments + replay chunks can be kept
// in Postgres so multiple app instances share storage without a filesystem
// or S3 (selected via CRUMB_STORAGE_PROVIDER=postgres). Bytes are stored
// base64-encoded in a text column — keeps us off postgres.js bytea encoding
// quirks; the ~33% overhead is acceptable until a real S3/R2 adapter lands.
// `key` is the opaque storage key the local provider also uses verbatim.
export const storageBlobs = pgTable("storage_blobs", {
  key: text("key").primaryKey(),
  contentType: text("content_type").notNull(),
  dataB64: text("data_b64").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type StorageBlob = typeof storageBlobs.$inferSelect;
export type NewStorageBlob = typeof storageBlobs.$inferInsert;

// ─── usage counters (per-workspace cost metering) ────────────
// One row per (workspace, metric, period). `period` is a UTC month key
// ("YYYY-MM") so caps reset monthly without a cron. `count` is a running
// total bumped via upsert at the metered boundary:
//   - metric "ai"          → +1 per LLM inference (clustering + ticket drafts)
//   - metric "replay_bytes"→ +N bytes per ingested replay chunk
// Caps live in lib/entitlements + lib/usage; this table is just the meter.
// Cloud-only in practice (the metered features are Cloud-gated), but the
// table exists everywhere — self-host simply never checks a cap.
export const usageCounters = pgTable("usage_counters", {
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  metric: varchar("metric", { length: 32 }).notNull(),
  period: varchar("period", { length: 7 }).notNull(), // "YYYY-MM" (UTC)
  // bigint for replay_bytes (can exceed 2^31 in a busy month); mode "number"
  // keeps the JS surface a plain number (safe < 2^53 ≈ 9 PB).
  count: bigint("count", { mode: "number" }).notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  pk: primaryKey({ columns: [t.workspaceId, t.metric, t.period] }),
}));

export type UsageCounter = typeof usageCounters.$inferSelect;

// Tokens the AI servers report, per workspace, UTC day and model
// (lib/ai/tokens). Counts only, never text.
export const aiTokens = pgTable("ai_tokens", {
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  day: date("day").notNull(),
  model: text("model").notNull(),
  calls: integer("calls").notNull().default(0),
  input: bigint("input", { mode: "number" }).notNull().default(0),
  output: bigint("output", { mode: "number" }).notNull().default(0),
}, (t) => ({
  pk: primaryKey({ columns: [t.workspaceId, t.day, t.model] }),
}));

// ─── webhook endpoints (outbound event subscriptions) ────────
// Vendors register HTTPS endpoints to receive signed events when an item's
// status changes (more event types can be added to `events` later). Each
// endpoint has its own HMAC secret used to sign the payload
// (X-Crumb-Signature: sha256=…). Delivery is best-effort with a short
// in-process retry; `failure_count` / `last_status` surface health in the UI
// and auto-pause a chronically failing endpoint.
export const webhookEndpoints = pgTable("webhook_endpoints", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  // Per-endpoint signing secret (hex). Generated on create.
  secret: text("secret").notNull(),
  // Event types this endpoint receives. v1 emits "item.status_changed".
  events: text("events").array().notNull().default(sql`'{"item.status_changed"}'`),
  active: boolean("active").notNull().default(true),
  lastStatus: integer("last_status"),
  lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
  failureCount: integer("failure_count").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWorkspace: index("webhook_endpoints_workspace_idx").on(t.workspaceId),
}));

export type WebhookEndpoint = typeof webhookEndpoints.$inferSelect;

// ─── webhook deliveries (per-attempt delivery log) ───────────
// One row per POST attempt (retries included), so settings can show what was
// sent and why it failed; webhook_endpoints keeps only the latest status.
// http_status is null when no response came back (timeout, network error,
// refused target); error is a short reason, never the response body.
// Retention: per endpoint, after each delivery or Send test, keep the newest
// 100 rows and none older than 30 days (lib/webhooks.ts pruneLog). The
// endpoint_id index below serves that prune.
export const webhookDeliveries = pgTable("webhook_deliveries", {
  id: uuid("id").primaryKey().defaultRandom(),
  endpointId: uuid("endpoint_id").notNull().references(() => webhookEndpoints.id, { onDelete: "cascade" }),
  eventId: text("event_id").notNull(),       // the emitted event's stable id
  eventType: varchar("event_type", { length: 64 }).notNull(),
  attempt: integer("attempt").notNull(),     // 1-based
  httpStatus: integer("http_status"),
  ok: boolean("ok").notNull(),
  error: text("error"),
  durationMs: integer("duration_ms"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  // Newest N for an endpoint: WHERE endpoint_id = $1 ORDER BY created_at DESC
  // LIMIT n is a bounded backward scan of this index.
  byEndpointCreated: index("webhook_deliveries_endpoint_created_idx").on(t.endpointId, t.createdAt),
}));

export type WebhookDelivery = typeof webhookDeliveries.$inferSelect;
export type NewWebhookDelivery = typeof webhookDeliveries.$inferInsert;

// ─── API keys (workspace-scoped bearer tokens for MCP / API access) ──
// A vendor mints a key from settings and hands it to an external client (an
// MCP host like Claude/Cursor, or a script). We store only the sha256 hash of
// the raw key — the same one-way scheme as `sessions.token_hash` — so a DB read
// can't recover a usable token. `prefix` is the first few visible chars, kept
// for display ("crumb_sk_a1b2…") so a vendor can recognize a key in the list.
//
// Every key is tied to its creator (`created_by_workspace_user_id`): there is
// no system/bot workspace user, and `status_events.by_workspace_user_id` /
// `replies.workspace_user_id` are NOT NULL, so a write made through a key is
// attributed to the person who minted it. Cascade-deleting the creator (e.g.
// removing a teammate) therefore revokes their keys.
export const apiKeys = pgTable("api_keys", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  // The actor for any write performed with this key.
  createdByWorkspaceUserId: uuid("created_by_workspace_user_id").notNull().references(() => workspaceUsers.id, { onDelete: "cascade" }),
  name: text("name").notNull(),                         // human label
  tokenHash: varchar("token_hash", { length: 128 }).notNull().unique(), // sha256 hex of the raw key
  prefix: varchar("prefix", { length: 24 }).notNull(),  // first visible chars, for display
  // What the key may do: read, write, admin (lib/api-scopes). Keys made
  // before scopes existed get read + write, which is what they could do then.
  scopes: text("scopes").array().notNull().default(sql`'{read,write}'::text[]`),
  // Set on an access token issued to an OAuth app (lib/oauth). It expires;
  // a key made on the API keys page has neither.
  oauthClientId: uuid("oauth_client_id").references((): AnyPgColumn => oauthClients.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  // Soft-revoke (keeps the row for the audit/list). A revoked key fails resolution.
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWorkspace: index("api_keys_workspace_idx").on(t.workspaceId),
}));

export type ApiKey = typeof apiKeys.$inferSelect;

// ─── OAuth apps (lib/oauth) ─────────────────────────────────
// A third-party app an admin registers. People in the workspace then grant
// it access through /oauth/authorize (authorization code + PKCE). The app
// gets short access tokens (api_keys rows with oauth_client_id) and a
// rotating refresh token.
export const oauthClients = pgTable("oauth_clients", {
  id: uuid("id").primaryKey().defaultRandom(),
  // Null: a shared client that an AI app (Claude, ChatGPT) registered for
  // itself at /oauth/register. It has no secret and works in any workspace
  // whose teammate approves it.
  workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 80 }).notNull(),
  clientId: varchar("client_id", { length: 64 }).notNull().unique(),
  secretHash: varchar("secret_hash", { length: 128 }).notNull(),
  redirectUris: text("redirect_uris").array().notNull(),
  createdByWorkspaceUserId: uuid("created_by_workspace_user_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
}, (t) => ({
  byWorkspace: index("oauth_clients_workspace_idx").on(t.workspaceId),
}));

export const oauthCodes = pgTable("oauth_codes", {
  codeHash: varchar("code_hash", { length: 128 }).primaryKey(),
  clientId: uuid("client_id").notNull().references(() => oauthClients.id, { onDelete: "cascade" }),
  workspaceUserId: uuid("workspace_user_id").notNull().references(() => workspaceUsers.id, { onDelete: "cascade" }),
  scopes: text("scopes").array().notNull(),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: varchar("code_challenge", { length: 128 }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
});

export const oauthRefreshTokens = pgTable("oauth_refresh_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  tokenHash: varchar("token_hash", { length: 128 }).notNull().unique(),
  clientId: uuid("client_id").notNull().references(() => oauthClients.id, { onDelete: "cascade" }),
  workspaceUserId: uuid("workspace_user_id").notNull().references(() => workspaceUsers.id, { onDelete: "cascade" }),
  scopes: text("scopes").array().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
}, (t) => ({
  byGrant: index("oauth_refresh_grant_idx").on(t.clientId, t.workspaceUserId),
}));

// ─── roadmap follows (customer subscribes to a public initiative) ────
// One row per (account_user, initiative). When a vendor moves a followed
// initiative's roadmap column or status, followers get a notification email.
export const roadmapFollows = pgTable("roadmap_follows", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  initiativeId: uuid("initiative_id").notNull().references(() => initiatives.id, { onDelete: "cascade" }),
  accountUserId: uuid("account_user_id").notNull().references(() => accountUsers.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniq: unique().on(t.initiativeId, t.accountUserId),
  byInitiative: index("roadmap_follows_initiative_idx").on(t.initiativeId),
}));

export type RoadmapFollow = typeof roadmapFollows.$inferSelect;

// ─── portal votes (one per person per idea on the public portal) ──
// The voter is an account_user, so a vote carries its account (for the team's
// own revenue view, never shown on the portal).
export const portalVotes = pgTable("portal_votes", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  itemId: uuid("item_id").notNull().references(() => items.id, { onDelete: "cascade" }),
  accountUserId: uuid("account_user_id").notNull().references(() => accountUsers.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniq: unique().on(t.itemId, t.accountUserId),
  byItem: index("portal_votes_item_idx").on(t.itemId),
}));

export type PortalVote = typeof portalVotes.$inferSelect;

// ─── public follows (anonymous email follows from the public pages) ────
// A visitor follows one public initiative from /<slug>/roadmap, or all
// updates (initiative_id null) from /<slug>/changelog. Double opt-in: mail
// goes only to rows with confirmed_at set and unsubscribed_at null. The
// emailed link carries a random token; only its sha256 is stored.
export const publicFollows = pgTable("public_follows", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  // null = all updates (the changelog page's follow).
  initiativeId: uuid("initiative_id").references(() => initiatives.id, { onDelete: "cascade" }),
  email: text("email").notNull(), // stored lowercased
  // The page's language when they followed: their emails come in it.
  locale: varchar("locale", { length: 16 }),
  tokenHash: text("token_hash").notNull().unique(), // sha256 hex of the confirm/unsubscribe token
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  unsubscribedAt: timestamp("unsubscribed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  // One follow per (workspace, scope, email). A plain unique treats NULLs as
  // distinct, so the all-updates scope folds to the nil uuid; lower() keeps it
  // per address even if a caller skips lowercasing. An expression index can't
  // be a typed onConflictDoUpdate target (drizzle 0.36): use
  // onConflictDoNothing() and follow up with an update.
  uniqScopeEmail: uniqueIndex("public_follows_scope_email_uniq").on(
    t.workspaceId,
    sql`coalesce(${t.initiativeId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    sql`lower(${t.email})`,
  ),
  byInitiative: index("public_follows_initiative_idx").on(t.initiativeId),
}));

export type PublicFollow = typeof publicFollows.$inferSelect;

// ─── feedback answers ("Ask your feedback"; feature 5) ───────
// History of natural-language Q&A over the corpus, with the item ids the
// answer cited. Kept so QBR exports can reuse a saved answer and so we can
// show recent questions. Cloud-only writes.
export const feedbackAnswers = pgTable("feedback_answers", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  question: text("question").notNull(),
  answer: text("answer").notNull(),
  citedItemIds: uuid("cited_item_ids").array(),
  model: varchar("model", { length: 64 }),
  askedByWorkspaceUserId: uuid("asked_by_workspace_user_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWorkspace: index("feedback_answers_workspace_idx").on(t.workspaceId, t.createdAt),
}));

export type ItemEmbedding = typeof itemEmbeddings.$inferSelect;
export type NewItemEmbedding = typeof itemEmbeddings.$inferInsert;
export type ReplaySummary = typeof replaySummaries.$inferSelect;
export type NewReplaySummary = typeof replaySummaries.$inferInsert;
export type FeedbackAnswer = typeof feedbackAnswers.$inferSelect;
export type NewFeedbackAnswer = typeof feedbackAnswers.$inferInsert;

// ─── retention rules and the deletion log (lib/privacy) ─────
// One rule per (workspace, kind, source): delete records of that kind older
// than `days`. kind: feedback (requests with their messages and files, by
// last activity) | captures (inbound captures) | replays (session replays).
// source applies to feedback and captures: "*" for every source, or one
// source key ("native", "email", "slack", "zendesk", ...). A rule for a
// source wins over the "*" rule of the same kind.
export const retentionRules = pgTable("retention_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  kind: varchar("kind", { length: 16 }).notNull(),
  source: varchar("source", { length: 16 }).notNull().default("*"),
  days: integer("days").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniq: unique("retention_rules_uniq").on(t.workspaceId, t.kind, t.source),
}));
export type RetentionRule = typeof retentionRules.$inferSelect;

// ─── health information vault and reports (lib/privacy/vault) ───
// The original of text or a file that PHI protection changed, sealed with
// lib/crypto-at-rest. Only the workspace's PHI reviewers open it, with a
// reason; each opening is a phi.original_viewed security log entry.
// why: "redacted" (redaction removed PHI at intake; kept phi_vault_days,
// then the hourly sweep deletes it), "held" (a file OCR could not read),
// "quarantine" (the request's text while a PHI report is open).
// field: title | body | reply | file. For a file, sealed holds the storage
// key of the sealed bytes.
export const phiVault = pgTable("phi_vault", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  itemId: uuid("item_id").references(() => items.id, { onDelete: "cascade" }),
  replyId: uuid("reply_id").references(() => replies.id, { onDelete: "cascade" }),
  attachmentId: uuid("attachment_id").references(() => attachments.id, { onDelete: "cascade" }),
  incidentId: uuid("incident_id").references((): AnyPgColumn => phiIncidents.id, { onDelete: "cascade" }),
  why: varchar("why", { length: 12 }).notNull(),
  field: varchar("field", { length: 8 }).notNull(),
  sealed: text("sealed").notNull(),
  kinds: text("kinds").array().notNull().default(sql`'{}'::text[]`),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWs: index("phi_vault_ws_idx").on(t.workspaceId, t.createdAt),
  byItem: index("phi_vault_item_idx").on(t.itemId),
  byAttachment: index("phi_vault_attachment_idx").on(t.attachmentId),
  byExpiry: index("phi_vault_expiry_idx").on(t.expiresAt),
}));
export type PhiVaultEntry = typeof phiVault.$inferSelect;

// A teammate reported PHI that redaction missed. The request is quarantined
// at once (items.quarantined_at): its text moves to phi_vault and every view
// shows a placeholder. A reviewer then confirms (removes the terms, keeps the
// incident record) or releases it (false alarm, text restored).
// status: open | confirmed | released.
export const phiIncidents = pgTable("phi_incidents", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  itemId: uuid("item_id").references(() => items.id, { onDelete: "set null" }),
  itemShortId: varchar("item_short_id", { length: 32 }).notNull(),
  reportedById: uuid("reported_by_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  note: text("note").notNull().default(""),
  status: varchar("status", { length: 12 }).notNull().default("open"),
  resolvedById: uuid("resolved_by_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  resolution: text("resolution"),
  removedCount: integer("removed_count").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWs: index("phi_incidents_ws_idx").on(t.workspaceId, t.status, t.createdAt),
}));
export type PhiIncident = typeof phiIncidents.$inferSelect;

// A PHI spot check: a reviewer reads a random sample of stored requests and
// marks each one clean or missed, to measure what redaction lets through.
// marks maps an item id to "clean" | "missed". A miss also files a report
// (phi_incidents), which quarantines the request.
export const phiSpotChecks = pgTable("phi_spot_checks", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  startedById: uuid("started_by_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  itemIds: uuid("item_ids").array().notNull(),
  marks: jsonb("marks").$type<Record<string, "clean" | "missed">>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (t) => ({
  byWs: index("phi_spot_checks_ws_idx").on(t.workspaceId, t.createdAt),
}));
export type PhiSpotCheck = typeof phiSpotChecks.$inferSelect;

// Proof that data was deleted: one row per deletion run, never the deleted
// content. reason: retention | subject_request. subject is a SHA-256 of the
// lowercased email or external id for a subject request (so the log itself
// holds no personal data), null for retention. counts maps a record kind to
// how many rows went.
export const deletionLog = pgTable("deletion_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  reason: varchar("reason", { length: 24 }).notNull(),
  ruleId: uuid("rule_id").references(() => retentionRules.id, { onDelete: "set null" }),
  subjectHash: varchar("subject_hash", { length: 64 }),
  counts: jsonb("counts").$type<Record<string, number>>().notNull(),
  byWorkspaceUserId: uuid("by_workspace_user_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  byApiKeyId: uuid("by_api_key_id"),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWs: index("deletion_log_ws_idx").on(t.workspaceId, t.at),
}));
export type DeletionLogEntry = typeof deletionLog.$inferSelect;

// ─── single sign-on and provisioning (ee/lib/sso) ───────────
// One identity provider per workspace, SAML 2.0 or OIDC. SAML keeps the
// IdP's entity id, sign-in URL and signing certificate (PEM); OIDC keeps the
// issuer, client id and the client secret sealed at rest (lib/crypto-at-rest).
// enforced: people on the workspace's verified domains must sign in through
// the IdP; magic links still work for admins, so a broken IdP can't lock the
// workspace out. jitRole: the role a person gets on their first SSO sign-in
// when nobody provisioned them (null = refuse unknown people).
export const ssoConnections = pgTable("sso_connections", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().unique().references(() => workspaces.id, { onDelete: "cascade" }),
  protocol: varchar("protocol", { length: 8 }).notNull(), // saml | oidc
  samlEntityId: text("saml_entity_id"),
  samlSsoUrl: text("saml_sso_url"),
  samlCert: text("saml_cert"),
  oidcIssuer: text("oidc_issuer"),
  oidcClientId: text("oidc_client_id"),
  oidcClientSecret: text("oidc_client_secret"),
  enforced: boolean("enforced").notNull().default(false),
  jitRole: varchar("jit_role", { length: 16 }).default("viewer"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
export type SsoConnection = typeof ssoConnections.$inferSelect;

// Email domains a workspace has proved it owns, by a DNS TXT record
// "crumb-verify=<token>" on the domain. A verified domain sends its people to
// the workspace's IdP from the sign-in page, and the IdP may only sign in
// addresses on these domains. A domain verifies for one workspace at most.
export const ssoDomains = pgTable("sso_domains", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  domain: text("domain").notNull(),
  token: varchar("token", { length: 64 }).notNull().default(sql`encode(gen_random_bytes(16), 'hex')`),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniq: unique("sso_domains_ws_domain_uniq").on(t.workspaceId, t.domain),
  // At most one workspace holds a domain verified.
  oneVerified: uniqueIndex("sso_domains_verified_uniq").on(t.domain).where(sql`verified_at is not null`),
}));
export type SsoDomain = typeof ssoDomains.$inferSelect;

// SCIM bearer tokens, shown once and stored as a SHA-256 (like api_keys).
export const scimTokens = pgTable("scim_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
  prefix: varchar("prefix", { length: 24 }).notNull(),
  createdByWorkspaceUserId: uuid("created_by_workspace_user_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// SCIM groups pushed by the IdP, with their members. An admin can map a
// group to a role (role_key); members then get that role.
export const scimGroups = pgTable("scim_groups", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  displayName: text("display_name").notNull(),
  externalId: text("external_id"),
  memberIds: uuid("member_ids").array().notNull().default(sql`'{}'::uuid[]`),
  // The role members get: "admin" | "pm" | "viewer" | "custom:<custom_roles.id>",
  // or null to leave roles alone. The strongest mapped group wins.
  roleKey: varchar("role_key", { length: 48 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWs: index("scim_groups_ws_idx").on(t.workspaceId),
}));

export const __sql = sql; // re-export for convenience

// ─── audit events (security audit log) ──────────────────────
// Who did what to the workspace's security and admin settings: sign-ins,
// members and roles, API keys, fields, imports, exports. Append-only: rows
// are never updated or deleted by the app (kept at least 6 years; the
// workspace's cascade delete is the only way out). Each row carries the hash
// of the one before it in the same workspace, so a changed or missing row
// breaks the chain (lib/audit.ts verifyChain). Streamed to a SIEM as the
// "audit.event" webhook.
export const auditEvents = pgTable("audit_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  // Position in the workspace's chain, from 1.
  seq: integer("seq").notNull(),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  // "member.role_changed", "api_key.created", … (lib/audit-catalog.ts)
  action: varchar("action", { length: 64 }).notNull(),
  actorType: varchar("actor_type", { length: 16 }).notNull(), // user | api_key | system
  actorId: uuid("actor_id"),
  actorLabel: text("actor_label").notNull(),
  targetType: varchar("target_type", { length: 32 }),
  targetId: text("target_id"),
  targetLabel: text("target_label"),
  meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
  ip: varchar("ip", { length: 64 }),
  userAgent: text("user_agent"),
  prevHash: varchar("prev_hash", { length: 64 }).notNull(),
  hash: varchar("hash", { length: 64 }).notNull(),
}, (t) => ({
  byWsAt: index("audit_events_ws_at_idx").on(t.workspaceId, t.at),
  uniqSeq: unique("audit_events_ws_seq_uniq").on(t.workspaceId, t.seq),
}));

export type AuditEvent = typeof auditEvents.$inferSelect;

// ─── custom roles ────────────────────────────────────────────
// A workspace's own roles. Each one starts from a built-in role (admin, pm,
// viewer: what the person can do) and takes permissions away (`deny`, from
// lib/permissions.ts: "arr.view", "data.export", …). `areaIds` is kept for
// scoping by product line (empty: the whole product).
export const customRoles = pgTable("custom_roles", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 60 }).notNull(),
  baseRole: varchar("base_role", { length: 16 }).notNull(),
  deny: text("deny").array().notNull().default(sql`'{}'::text[]`),
  // The permissions the role has. Null on a role made before this column:
  // then it is the base role minus `deny` (lib/permissions customAllow).
  allow: text("allow").array(),
  // Set on a workspace's own version of a built-in role ("admin", "pm",
  // "support", "viewer"): everyone with that role gets this row's `allow`.
  builtIn: varchar("built_in", { length: 16 }),
  areaIds: uuid("area_ids").array().notNull().default(sql`'{}'::uuid[]`),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniqName: unique("custom_roles_ws_name_uniq").on(t.workspaceId, t.name),
  oneBuiltIn: uniqueIndex("custom_roles_ws_built_in_uniq").on(t.workspaceId, t.builtIn).where(sql`built_in IS NOT NULL`),
}));

// One permission given to one person on top of their role, often for a while.
export const accessGrants = pgTable("access_grants", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  workspaceUserId: uuid("workspace_user_id").notNull().references(() => workspaceUsers.id, { onDelete: "cascade" }),
  permission: varchar("permission", { length: 40 }).notNull(),
  // The name stays when the person who gave it leaves.
  grantedByName: text("granted_by_name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  endedAt: timestamp("ended_at", { withTimezone: true }),
}, (t) => ({
  byUser: index("access_grants_user_idx").on(t.workspaceUserId),
  oneLive: uniqueIndex("access_grants_live_uniq").on(t.workspaceUserId, t.permission).where(sql`ended_at IS NULL`),
}));

// A teammate asks for a permission; someone who may give it answers.
export const accessRequests = pgTable("access_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  workspaceUserId: uuid("workspace_user_id").notNull().references(() => workspaceUsers.id, { onDelete: "cascade" }),
  permission: varchar("permission", { length: 40 }).notNull(),
  days: integer("days"), // how long they need it; null = no end date
  why: text("why").notNull().default(""),
  status: varchar("status", { length: 12 }).notNull().default("open"), // open | approved | declined
  decidedByName: text("decided_by_name"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWorkspace: index("access_requests_ws_idx").on(t.workspaceId, t.status),
  oneOpen: uniqueIndex("access_requests_open_uniq").on(t.workspaceUserId, t.permission).where(sql`status = 'open'`),
}));

// A quarterly look at who has what. `record` is the saved proof: the people,
// their access and the decision, as they were when the review was finished.
export const accessReviews = pgTable("access_reviews", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  period: varchar("period", { length: 8 }).notNull(), // 2026-Q4
  decisions: jsonb("decisions").notNull().default(sql`'{}'::jsonb`),
  record: jsonb("record"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedByName: text("finished_by_name"),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (t) => ({
  onePerPeriod: unique("access_reviews_ws_period_uniq").on(t.workspaceId, t.period),
}));

export type CustomRole = typeof customRoles.$inferSelect;

// ─── queues and routing rules ────────────────────────────────
// A queue is a named list of requests with its own first-reply target
// ("Support", 4 hours). Routing rules run in order on every new request; the
// first match sets its queue, assignee and type. Matching lives in
// apps/dashboard/lib/routing.ts.
export const queues = pgTable("queues", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 60 }).notNull(),
  // First reply due this many hours after the request arrives. null: the
  // workspace's first_reply_target_hours.
  replyTargetHours: integer("reply_target_hours"),
  // Who hears the Slack reminder for an unassigned request.
  ownerWorkspaceUserId: uuid("owner_workspace_user_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniqName: unique("queues_ws_name_uniq").on(t.workspaceId, t.name),
}));
export type Queue = typeof queues.$inferSelect;

export type RoutingMatch = {
  areaIds?: string[];   // product map node or any node under it
  keywords?: string[];  // any word in the title or body, case ignored
  types?: string[];     // bug | idea | question | integration
  sources?: string[];   // items.source ("widget" for null)
};

export const routingRules = pgTable("routing_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  position: integer("position").notNull().default(0),
  name: varchar("name", { length: 80 }).notNull(),
  match: jsonb("match").$type<RoutingMatch>().notNull().default({}),
  queueId: uuid("queue_id").references(() => queues.id, { onDelete: "set null" }),
  assigneeId: uuid("assignee_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  setType: varchar("set_type", { length: 16 }),
  // Where it goes: fix | product | person (lib/flow). null: a person.
  outcome: varchar("outcome", { length: 8 }),
  enabled: boolean("enabled").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWs: index("routing_rules_ws_idx").on(t.workspaceId, t.position),
}));
export type RoutingRule = typeof routingRules.$inferSelect;

// Where each request went and why (apps/dashboard/lib/flow): the rule that
// matched, every check on the way to an auto-fix, and the one that stopped it.
// Written once per request. A teammate's correction is kept beside it, so the
// share that was right the first time can be counted.
export const flowDecisions = pgTable("flow_decisions", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  itemId: uuid("item_id").notNull().references(() => items.id, { onDelete: "cascade" }).unique(),
  ruleId: uuid("rule_id").references(() => routingRules.id, { onDelete: "set null" }),
  ruleName: varchar("rule_name", { length: 80 }), // as it was then; null: no rule matched
  type: varchar("type", { length: 16 }).notNull(), // what it was read as
  wanted: varchar("wanted", { length: 8 }).notNull(), // fix | product | person
  lane: varchar("lane", { length: 8 }).notNull(), // where it went
  stopped: varchar("stopped", { length: 12 }), // the check that stopped a fix
  checks: jsonb("checks").$type<Array<{ key: string; ok: boolean }>>().notNull().default([]),
  correctedLane: varchar("corrected_lane", { length: 8 }),
  correctedById: uuid("corrected_by_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  correctedAt: timestamp("corrected_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWs: index("flow_decisions_ws_idx").on(t.workspaceId, t.createdAt),
}));
export type FlowDecision = typeof flowDecisions.$inferSelect;

// ─── signals (feedback analytics at volume) ───────────────────
// High-volume feedback records for analytics: app store reviews, TestFlight
// notes, social posts, survey answers, bulk uploads. A signal is one thing a
// person said. It is counted, segmented and (later) sorted into topics; it is
// not a request, has no status and nobody replies to it. Requests (items) are
// mirrored in as kind "crumb" so the analytics see everything.

export type SignalSourceKind = "appstore" | "testflight" | "googleplay" | "reddit" | "x" | "discourse";

// Non-secret settings per source. The secret (an App Store Connect .p8 key, a
// Google service account JSON, a bearer token) is sealed in signal_sources.secret.
export type SignalSourceConfig = {
  appId?: string;        // App Store Connect app id (appstore, testflight)
  keyId?: string;        // App Store Connect key id
  issuerId?: string;     // App Store Connect issuer id
  packageName?: string;  // Google Play package name
  query?: string;        // keywords for social sources
  baseUrl?: string;      // Discourse forum URL
  subreddits?: string[]; // Reddit communities to search
};

export const signalSources = pgTable("signal_sources", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  kind: varchar("kind", { length: 16 }).notNull(),
  name: varchar("name", { length: 80 }).notNull(),
  config: jsonb("config").$type<SignalSourceConfig>().notNull().default({}),
  secret: text("secret"), // sealed
  cursor: text("cursor"),
  status: varchar("status", { length: 12 }).notNull().default("active"), // active | error | paused
  error: text("error"),
  // Failure streak for the backoff, and the claim a running sync holds.
  failures: integer("failures").notNull().default(0),
  syncingSince: timestamp("syncing_since", { withTimezone: true }),
  lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWs: index("signal_sources_ws_idx").on(t.workspaceId),
}));
export type SignalSource = typeof signalSources.$inferSelect;

export const signals = pgTable("signals", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  sourceId: uuid("source_id").references(() => signalSources.id, { onDelete: "set null" }),
  // appstore | testflight | googleplay | reddit | x | discourse | crumb | api | reaction
  kind: varchar("kind", { length: 16 }).notNull(),
  // The source's own id, so a re-pull or a re-upload updates instead of adding.
  externalId: text("external_id").notNull(),
  // production | beta. Beta is TestFlight, Play testing tracks and any upload
  // or widget build marked beta; analytics leave it out unless asked.
  channel: varchar("channel", { length: 12 }).notNull().default("production"),
  title: text("title"),
  body: text("body").notNull(),
  lang: varchar("lang", { length: 8 }),
  rating: integer("rating"), // 1..5 stars where the source has them
  author: text("author"),
  url: text("url"),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  platform: varchar("platform", { length: 12 }), // ios | android | web | other
  appVersion: varchar("app_version", { length: 40 }),
  osVersion: varchar("os_version", { length: 40 }),
  device: varchar("device", { length: 80 }),
  country: varchar("country", { length: 8 }),
  accountId: uuid("account_id").references(() => accounts.id, { onDelete: "set null" }),
  itemId: uuid("item_id").references(() => items.id, { onDelete: "cascade" }),
  // A review or post a teammate added to a request as evidence (Inbox "Not
  // sorted yet"). Unlike itemId (a request's own mirror), deleting the
  // request keeps the review.
  evidenceItemId: uuid("evidence_item_id").references(() => items.id, { onDelete: "set null" }),
  // When a teammate sorted it: added to a request or dismissed. Null = still
  // in "Not sorted yet".
  sortedAt: timestamp("sorted_at", { withTimezone: true }),
  meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
  // ── Crumb AI (Cloud only; phase 6) ──
  embedding: vector1024("embedding"),
  // -1..1 for the whole signal. Null until read; pages fall back to the rating.
  sentiment: doublePrecision("sentiment"),
  topicId: uuid("topic_id").references((): AnyPgColumn => signalTopics.id, { onDelete: "set null" }),
  topicScore: doublePrecision("topic_score"),
  // ai: placed by similarity; human: a teammate put it there.
  topicSource: varchar("topic_source", { length: 8 }),
  aspects: jsonb("aspects").$type<SignalAspect[]>(),
  // A one-line English gist for signals in another language.
  gist: text("gist"),
  // human: a teammate set the sentiment; the AI never overwrites it.
  sentimentSource: varchar("sentiment_source", { length: 8 }),
  embeddedAt: timestamp("embedded_at", { withTimezone: true }),
  readAt: timestamp("read_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniqExternal: unique("signals_ws_kind_external_uniq").on(t.workspaceId, t.kind, t.externalId),
  byWsTime: index("signals_ws_time_idx").on(t.workspaceId, t.occurredAt),
  byWsVersion: index("signals_ws_version_idx").on(t.workspaceId, t.platform, t.appVersion),
  byWsTopic: index("signals_ws_topic_idx").on(t.workspaceId, t.topicId, t.occurredAt),
  byEvidence: index("signals_evidence_idx").on(t.evidenceItemId),
  // Deleting a request or a customer looks its signals up.
  byItem: index("signals_item_idx").on(t.itemId),
  byAccount: index("signals_account_idx").on(t.accountId),
}));
export type Signal = typeof signals.$inferSelect;
export type NewSignal = typeof signals.$inferInsert;

// ─── signal topics (phase 6: themes for analytics at volume) ──
// What signals are about, as a two-level tree: topics and sub-topics. Crumb AI
// finds new ones by clustering signal embeddings (status "emerging" until a
// teammate confirms or two weeks pass) and sorts each new signal to the
// nearest topic centroid. Every change to the tree is a numbered taxonomy
// version, so a report can say which version it used.
export const signalTopics = pgTable("signal_topics", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  parentId: uuid("parent_id").references((): AnyPgColumn => signalTopics.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 80 }).notNull(),
  description: text("description"),
  status: varchar("status", { length: 10 }).notNull().default("active"), // active | emerging | retired
  origin: varchar("origin", { length: 8 }).notNull().default("human"),   // ai | human
  centroid: vector1024("centroid"),
  // How many signals built the centroid, so new members move it by the right amount.
  centroidN: integer("centroid_n").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWs: index("signal_topics_ws_idx").on(t.workspaceId, t.parentId),
}));
export type SignalTopic = typeof signalTopics.$inferSelect;

export type TaxonomySnapshot = Array<{ id: string; parentId: string | null; name: string; status: string }>;

export const signalTaxonomyVersions = pgTable("signal_taxonomy_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  note: text("note").notNull(),
  byWorkspaceUserId: uuid("by_workspace_user_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  snapshot: jsonb("snapshot").$type<TaxonomySnapshot>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniqVersion: unique("signal_taxonomy_ws_version_uniq").on(t.workspaceId, t.version),
}));

// A teammate's check of Crumb AI on one signal: "right", or moved to another
// topic (or none), and optionally the sentiment. The accuracy report counts
// these. ai_* hold what the AI said at the time, so a later change to the
// signal never rewrites history.
export const signalReviews = pgTable("signal_reviews", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  signalId: uuid("signal_id").notNull().references(() => signals.id, { onDelete: "cascade" }),
  // sample: picked at random for review (unbiased); correction: a teammate moved it on their own.
  via: varchar("via", { length: 10 }).notNull(),
  aiTopicId: uuid("ai_topic_id").references(() => signalTopics.id, { onDelete: "set null" }),
  aiTopicName: varchar("ai_topic_name", { length: 80 }),
  humanTopicId: uuid("human_topic_id").references(() => signalTopics.id, { onDelete: "set null" }),
  humanTopicName: varchar("human_topic_name", { length: 80 }),
  topicRight: boolean("topic_right").notNull(),
  aiSentiment: doublePrecision("ai_sentiment"),
  // -1, 0 or 1 when the teammate judged the sentiment.
  humanSentiment: integer("human_sentiment"),
  taxonomyVersion: integer("taxonomy_version").notNull().default(0),
  byWorkspaceUserId: uuid("by_workspace_user_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWsTime: index("signal_reviews_ws_time_idx").on(t.workspaceId, t.createdAt),
  bySignal: index("signal_reviews_signal_idx").on(t.signalId),
}));

export type GoldRow = { text: string; lang: string | null; topic: string | null; sentiment: -1 | 0 | 1 | null };
export type EvalResult = {
  n: number; placeMin: number; model: string;
  topic: { labeled: number; correct: number; abstained: number; perTopic: Array<{ name: string; tp: number; fp: number; fn: number }>;
    confusion: Array<{ expected: string; got: string; n: number }> };
  sentiment: { labeled: number; correct: number };
  // The floor at which the most labeled rows come out right, from 0.40 to 0.80.
  sweep: Array<{ placeMin: number; precision: number; coverage: number }>;
};

// A gold-set run: a buyer's labeled examples, classified the same way live
// signals are, without saving them as signals.
export const signalEvals = pgTable("signal_evals", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 120 }).notNull(),
  status: varchar("status", { length: 10 }).notNull().default("queued"), // queued | running | done | failed
  rows: jsonb("rows").$type<GoldRow[]>().notNull(),
  result: jsonb("result").$type<EvalResult>(),
  error: text("error"),
  taxonomyVersion: integer("taxonomy_version").notNull().default(0),
  byWorkspaceUserId: uuid("by_workspace_user_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (t) => ({
  byWs: index("signal_evals_ws_idx").on(t.workspaceId, t.createdAt),
}));

// Spike alerts on signals (phase 6). A rule watches a slice of signals (a
// Signals query string: source, platform, version, channel, language, topic)
// for more signals, or more negative ones, than usual in a recent window.
export type SignalAlertConfig = {
  query: string;                          // signalQuery() format, no range
  metric: "volume" | "negative";
  windowHours: 1 | 6 | 24;
  sensitivity: "low" | "normal" | "high";
  perTopic: boolean;                      // one check per topic, else the slice as a whole
  recipients: string[];                   // workspace_user ids, emailed
  slack: { id: string; name: string } | null;
  webhook: boolean;                       // signal.spike event to the workspace's endpoints
};

export const signalAlertRules = pgTable("signal_alert_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 80 }).notNull(),
  config: jsonb("config").$type<SignalAlertConfig>().notNull(),
  enabled: boolean("enabled").notNull().default(true),
  byWorkspaceUserId: uuid("by_workspace_user_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWs: index("signal_alert_rules_ws_idx").on(t.workspaceId),
}));
export type SignalAlertRule = typeof signalAlertRules.$inferSelect;

// One fired alert. topic_id null with perTopic false means the whole slice.
export const signalAlerts = pgTable("signal_alerts", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  ruleId: uuid("rule_id").references(() => signalAlertRules.id, { onDelete: "set null" }),
  ruleName: varchar("rule_name", { length: 80 }).notNull(),
  topicId: uuid("topic_id").references(() => signalTopics.id, { onDelete: "set null" }),
  topicName: varchar("topic_name", { length: 80 }),
  metric: varchar("metric", { length: 10 }).notNull(),
  windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
  windowEnd: timestamp("window_end", { withTimezone: true }).notNull(),
  observed: integer("observed").notNull(),
  expected: doublePrecision("expected").notNull(),
  p: doublePrecision("p").notNull(),
  sampleIds: jsonb("sample_ids").$type<string[]>().notNull().default([]),
  delivered: jsonb("delivered").$type<{ emails: number; slack: boolean; webhook: boolean }>().notNull().default({ emails: 0, slack: false, webhook: false }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWsTime: index("signal_alerts_ws_time_idx").on(t.workspaceId, t.createdAt),
  byRuleTopic: index("signal_alerts_rule_topic_idx").on(t.ruleId, t.topicId, t.createdAt),
}));

// Business outcomes for topic impact (phase 6): who churned or converted,
// and when. Keyed to an account, or to a person by email (signals.author).
// Uploaded by a teammate; won and lost CRM deals count too, read live from
// crm_opportunities, so they are not copied here.
export const signalOutcomes = pgTable("signal_outcomes", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  accountId: uuid("account_id").references(() => accounts.id, { onDelete: "cascade" }),
  person: varchar("person", { length: 200 }),         // lower-cased email, when not an account
  outcome: varchar("outcome", { length: 8 }).notNull(), // churn | convert
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  valueCents: bigint("value_cents", { mode: "number" }).notNull().default(0),
  // Same subject, outcome and day uploaded twice is one row.
  dedupeKey: varchar("dedupe_key", { length: 300 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniq: unique("signal_outcomes_dedupe_uniq").on(t.workspaceId, t.dedupeKey),
  byWs: index("signal_outcomes_ws_idx").on(t.workspaceId, t.outcome, t.occurredAt),
}));

// Sentiment per topic a signal mentions: [{ t: topic id, s: -1..1 }].
export type SignalAspect = { t: string; s: number };


// ─── Crumb Line (AI feedback agent) ──────────────────────────
// A conversation between an end customer and the agent, on one channel. The
// agent files at most one request per conversation (item_id). status: open
// (the agent is talking), human (handed to a teammate, shows in Needs you),
// closed. safety is set when a message looked like harm or abuse; the team is
// paged at once. The web channel resumes by a token kept in the visitor's
// browser; only its sha256 is stored.
export const conversations = pgTable("conversations", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  channel: varchar("channel", { length: 12 }).notNull(), // web | email | sms | whatsapp | voice
  accountUserId: uuid("account_user_id").references(() => accountUsers.id, { onDelete: "set null" }),
  itemId: uuid("item_id").references(() => items.id, { onDelete: "set null" }),
  status: varchar("status", { length: 8 }).notNull().default("open"),
  handoffReason: varchar("handoff_reason", { length: 24 }),
  safety: boolean("safety").notNull().default(false),
  lang: varchar("lang", { length: 8 }),
  // What the customer said they are, until a contact exists: name, business.
  visitor: jsonb("visitor").$type<{ name?: string; business?: string }>().notNull().default({}),
  tokenHash: varchar("token_hash", { length: 64 }),
  agentTurns: integer("agent_turns").notNull().default(0),
  lastCustomerAt: timestamp("last_customer_at", { withTimezone: true }),
  // When the background reviewer last read this chat (lib/agent). It reads a
  // chat again only after the customer writes again.
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byWsStatus: index("conversations_ws_status_idx").on(t.workspaceId, t.status, t.updatedAt),
  byToken: uniqueIndex("conversations_token_uniq").on(t.tokenHash),
  byItem: index("conversations_item_idx").on(t.itemId),
}));

export type Conversation = typeof conversations.$inferSelect;

// One message. role: customer | agent | teammate | system. A teammate's
// message names them. meta: what the agent did on that turn (action, the
// request it filed or matched), for the transcript and the security log.
export const conversationMessages = pgTable("conversation_messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  conversationId: uuid("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  role: varchar("role", { length: 10 }).notNull(),
  body: text("body").notNull(),
  workspaceUserId: uuid("workspace_user_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  meta: jsonb("meta").$type<Record<string, unknown>>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byConversation: index("conversation_messages_conv_idx").on(t.conversationId, t.createdAt),
}));

export type ConversationMessage = typeof conversationMessages.$inferSelect;

// ─── background reviewer (heartbeat agent) ───────────────────
// Every few minutes the reviewer looks over a workspace and proposes fixes:
// place a request on the map, merge two requests, add a chat's request to a
// roadmap entry, hand a chat to a person. Each proposal waits in Needs you for
// a teammate's yes or no; nothing changes before that. `key` names the thing
// proposed ("merge:<a>:<b>"), unique per workspace, so a proposal someone
// said no to never comes back. reason is written by code, never by the model.
export const agentProposals = pgTable("agent_proposals", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  kind: varchar("kind", { length: 12 }).notNull(), // place | merge | vote | handoff
  key: varchar("key", { length: 120 }).notNull(),
  itemId: uuid("item_id").references(() => items.id, { onDelete: "cascade" }),
  targetItemId: uuid("target_item_id").references((): AnyPgColumn => items.id, { onDelete: "cascade" }),
  areaId: uuid("area_id").references(() => productAreas.id, { onDelete: "cascade" }),
  initiativeId: uuid("initiative_id").references(() => initiatives.id, { onDelete: "cascade" }),
  conversationId: uuid("conversation_id").references(() => conversations.id, { onDelete: "cascade" }),
  // handoff: the reason the chat goes to a person (asked, cancel, angry, ...).
  detail: varchar("detail", { length: 24 }),
  reason: text("reason").notNull(),
  // pending | accepted | rejected | stale (the thing changed before anyone answered)
  // | none (the reviewer looked and had nothing to propose; people never see it)
  status: varchar("status", { length: 10 }).notNull().default("pending"),
  model: varchar("model", { length: 64 }),
  decidedByWorkspaceUserId: uuid("decided_by_workspace_user_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
}, (t) => ({
  uniqKey: uniqueIndex("agent_proposals_ws_key_uniq").on(t.workspaceId, t.key),
  byWsStatus: index("agent_proposals_ws_status_idx").on(t.workspaceId, t.status, t.createdAt),
}));

export type AgentProposal = typeof agentProposals.$inferSelect;

// One heartbeat for one workspace: what it looked at and what it proposed.
// Settings shows the last run, so the team can see it is alive.
export const agentRuns = pgTable("agent_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  looked: integer("looked").notNull().default(0),
  proposed: integer("proposed").notNull().default(0),
  modelCalls: integer("model_calls").notNull().default(0),
  // The newest request whose duplicates this run fully checked. The next run
  // goes on from there, so a run cut short never skips a request.
  mergeCursor: timestamp("merge_cursor", { withTimezone: true }),
  // Why it stopped early: "yield" (live AI work waited), "budget", "cap", "error".
  stopped: varchar("stopped", { length: 12 }),
}, (t) => ({
  byWs: index("agent_runs_ws_idx").on(t.workspaceId, t.startedAt),
}));

// ─── fixes written by AI ─────────────────────────────────────
// "Fix with AI" on a request (apps/dashboard/lib/fix). Crumb writes a small
// change, opens a GitHub issue that holds it as a diff, and the repository's
// own workflow tests it and opens the pull request.
//   writing   the model is at work
//   testing   the issue is open and the workflow runs
//   ready     the pull request is open
//   people    no change, or it didn't pass: a person takes it (why, detail)
export const fixRuns = pgTable("fix_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  itemId: uuid("item_id").notNull().references(() => items.id, { onDelete: "cascade" }),
  repo: text("repo").notNull(),
  // writing | held | testing | ready | shipping | shipped | people
  // held: written, not on GitHub yet. In a public repository a teammate reads
  // it before the world does.
  status: varchar("status", { length: 10 }).notNull().default("writing"),
  // Started by a customer's report, not a click; asked to ship without review.
  auto: boolean("auto").notNull().default(false),
  ship: boolean("ship").notNull().default(false),
  // too_big | sensitive | unsure | no_code | no_test | failed | tests | ship | undone | stuck | turned_down
  why: varchar("why", { length: 12 }),
  detail: text("detail"),
  summary: text("summary"),
  diff: text("diff"),
  // The new test that comes with it: fails without the fix, passes with it.
  testDiff: text("test_diff"),
  changedLines: integer("changed_lines"),
  issueKey: text("issue_key"), // owner/repo#N
  issueUrl: text("issue_url"),
  prUrl: text("pr_url"),
  // merged | rejected, by whom on GitHub, once the pull request is closed.
  verdict: varchar("verdict", { length: 8 }),
  decidedBy: text("decided_by"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  model: varchar("model", { length: 64 }),
  requestedById: uuid("requested_by_id").references(() => workspaceUsers.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byItem: index("fix_runs_item_idx").on(t.itemId, t.createdAt),
  byWsStatus: index("fix_runs_ws_status_idx").on(t.workspaceId, t.status),
  // One at a time per request, also when two people click at once.
  oneActive: uniqueIndex("fix_runs_active_uniq").on(t.itemId).where(sql`status in ('writing', 'held', 'testing', 'shipping')`),
}));

export type FixRun = typeof fixRuns.$inferSelect;

// "This one report may ship without review": made when a rule picks the report
// and an admin allowed shipping, good for one request and one run, for a few
// minutes. A click or a retry has none, so it always ends in a pull request
// for an engineer.
export const fixPasses = pgTable("fix_passes", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  repo: text("repo").notNull(),
  hash: varchar("hash", { length: 64 }).notNull().unique(),
  createdById: uuid("created_by_id").notNull().references(() => workspaceUsers.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  // The request that took it, then the run that used it up.
  itemId: uuid("item_id").references(() => items.id, { onDelete: "cascade" }),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ byItem: index("fix_passes_item_idx").on(t.itemId) }));

// ─── push notifications (mobile SDKs) ────────────────────────
// A customer's phone that hears about replies: the push token the app got from
// Firebase. It belongs to whoever registered it last, so a shared phone never
// rings for the person before.
export const pushDevices = pgTable("push_devices", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  accountUserId: uuid("account_user_id").notNull().references(() => accountUsers.id, { onDelete: "cascade" }),
  token: text("token").notNull(),
  platform: varchar("platform", { length: 8 }).notNull(), // ios | android
  locale: varchar("locale", { length: 16 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniqToken: unique("push_devices_ws_token_uniq").on(t.workspaceId, t.token),
  byPerson: index("push_devices_person_idx").on(t.accountUserId),
}));

// The workspace's own Firebase project. key is its service account JSON,
// sealed. brokenAt: Google refused the key, so pushes wait for a new one.
export const pushKeys = pgTable("push_keys", {
  workspaceId: uuid("workspace_id").primaryKey().references(() => workspaces.id, { onDelete: "cascade" }),
  projectId: text("project_id").notNull(),
  key: text("key").notNull(),
  brokenAt: timestamp("broken_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
