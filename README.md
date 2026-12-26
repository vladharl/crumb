<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/logo-dark.svg">
    <img src="docs/assets/brand/logo-light.svg" alt="Crumb" width="220">
  </picture>
</p>

<p align="center"><strong>Open-source customer feedback for B2B software teams.</strong><br>
See who asked, what they pay, and tell them when it ships.</p>

<p align="center">
  <a href="https://crumb-app.localhostlabs.net/demo">Live demo</a> ·
  <a href="#self-host">Self-host</a> ·
  <a href="https://crumb.localhostlabs.net/docs">Docs</a> ·
  <a href="https://crumb.localhostlabs.net/product">All features</a> ·
  <a href="https://crumb.localhostlabs.net/pricing">Crumb Cloud</a>
</p>

![The Home page: replies, merges and shipped work that wait on you, and the requests with the most revenue behind them](docs/assets/readme/home.webp)

```bash
git clone https://github.com/vladharl/crumb && cd crumb
docker compose up -d --build
docker compose logs dashboard   # open the setup link it prints
```

Crumb is free to self-host under AGPL-3.0. [Crumb Cloud](https://crumb.localhostlabs.net/pricing) has a Free plan, and paid plans start at $29 a month for the whole team.

## What it does

### Collect

![The feedback widget open in an app, with the list on the left and a conversation on the right](docs/assets/readme/widget.webp)

- **Widget:** one script tag, in 8 languages. Customers can add screenshots, voice notes and one-tap reactions.
- **Ideas portal:** customers post, vote and comment. A board can be public or private to one account.
- **Your other tools:** email, Slack, Discord, GitHub, Intercom, Freshdesk and Gong. App Store, Google Play, Reddit, X and Discourse are in beta.
- **Crumb Line** (Cloud): an AI assistant customers can talk to. It files the request, and it is off until an admin turns it on.

### Sort

![The Inbox, with the requests that wait for an answer, their customers and when each answer is due](docs/assets/readme/inbox.webp)

- **Whose turn it is:** the inbox starts with the answer that is due first.
- **Reply times:** set how soon each team answers, and who gets the reminder.
- **Views:** filter by several conditions, then save the view for yourself or your team.
- **Your own fields** on requests and customers.

### Automate

![Who gets what: the rules that send each new request to a team, a person or auto-fix](docs/assets/readme/automation.webp)

- **Rules:** send each new request to a team, a person or a product area. Try a rule on past requests before you turn it on.
- **Fix with AI** (Cloud): Crumb writes a code fix for a small bug, with a test, and opens a pull request on GitHub.
- **Auto-fix** (Cloud): a rule starts the fix. You choose if a teammate approves it.

### Decide

![A request page with the conversation, the account, its revenue and the status](docs/assets/readme/request.webp)

- **Revenue on every request:** from Salesforce, HubSpot, Stripe or Intercom, from a CSV file, or by hand.
- **Scoring:** by revenue, by RICE, or by a formula you write.
- **Product map:** see where the requests are, by area.
- **Deals and renewals:** link Salesforce opportunities to a request.

### Build and tell

![The roadmap board with the revenue at stake on each card](docs/assets/readme/roadmap.webp)

- **Tickets:** create or link them in Linear, Jira, GitHub, ServiceNow or Azure DevOps (beta). The status comes back.
- **Roadmap:** a board or a timeline. Share it in public, or by a private link.
- **Customer updates:** the people who asked get an email or see it in the widget.
- **Changelog:** a public page, an embed, and RSS and Atom feeds.

### Learn

![The Reports overview with waiting time and top requests](docs/assets/readme/reports.webp)

- **Dashboards:** sent by email or to a Slack channel each week.
- **Customer reviews:** a printable page for each account.

### For developers and IT

- **[MCP server](docs/API.md#mcp-server):** your AI assistant can do what your team does in Crumb, from replies to settings. Works with ChatGPT (nine main tools for now), Claude, Cursor and others.
- [REST API, OAuth apps and webhooks](docs/API.md).
- Custom roles, an audit log, redaction, retention rules and data requests.
- Single sign-on, SCIM and [health data protection](docs/HIPAA.md) with an Enterprise license.
- [iOS, Android, React Native and Flutter SDKs](sdks/README.md) and a [browser extension](integrations/browser-extension/README.md), all in beta.

"Beta" features are ready to try, and they can still change.

## What's here

```
crumb/
├── apps/
│   ├── dashboard/      # Next.js app and the public API
│   └── widget/         # The customer widget (plain TypeScript)
├── packages/
│   ├── db/             # Drizzle schema, Postgres client and sample data
│   └── ui/             # Shared design system
├── sdks/               # iOS, Android, React Native and Flutter
├── integrations/       # Salesforce app, browser extension
├── docs/               # API reference, HIPAA guide
└── demos/              # Playwright and Remotion scripts for the demo video
```

## Run locally

You need **Node 22+**, **pnpm 11+**, and **Docker** (for Postgres).

```bash
pnpm install
pnpm db:up         # boots Postgres 16 (with pgvector) in docker on :5432
export DATABASE_URL=postgres://crumb:crumb@localhost:5432/crumb
pnpm db:migrate    # applies the migrations, which also create the pgcrypto + vector extensions
pnpm db:seed       # populates one workspace (southbeam) with sample data
pnpm widget:build  # builds the embed widget → apps/dashboard/public/widget.js
cp apps/dashboard/.env.local.example apps/dashboard/.env.local
pnpm dev           # → http://localhost:3000
```

The dashboard requires login, and sign-in is invite-only. There are two first-run paths, pick one:
- **Fresh / empty DB** (skip `pnpm db:seed`): mint a one-time setup link with `CRUMB_APP_URL=http://localhost:3000 pnpm --filter @crumb/db cli setup-link`, open it, and create the first workspace and its admin. The link works once and expires after 60 minutes. Opening `/onboard` without a link explains how to get one.
- **Seeded demo** (`pnpm db:seed`): log in at **http://localhost:3000/login** as a seeded admin (e.g. `lina@southbeam.io`); the seed creates the `southbeam` workspace + sample data. Magic links go to whichever email provider is configured, by default stdout (read from the dev terminal or `docker compose logs dashboard`); set `CRUMB_EMAIL_PROVIDER=smtp` (or `resend` with `CRUMB_TIER=cloud`) for real delivery, see [Email delivery](#email-delivery). A 7-day session cookie is set; sign out clears it.

### Self-host vs. Crumb Cloud

Crumb ships from one repo to two deployment shapes, a **community** build for self-host and a **cloud** build for the hosted tier:

| Capability | Self-host (default) | Crumb Cloud |
| --- | --- | --- |
| Widget, ideas portal, public roadmap, changelog | ✅ | ✅ |
| Inbox, statuses, product map, scoring, custom fields | ✅ | ✅ |
| Dashboards and customer reviews | ✅ | ✅ |
| REST API, webhooks, OAuth apps, MCP server | ✅ | ✅ |
| Roles, audit log, privacy controls | ✅ | ✅ |
| Inbound email | ✅ | ✅ |
| Outgoing email | your SMTP server | managed |
| Microsoft Teams channel | webhook URL | webhook URL |
| Slack | your own Slack app | ✅ |
| Linear, Jira, GitHub, ServiceNow, Azure DevOps | your own apps | Team plan |
| Salesforce, HubSpot, Stripe | your own apps and keys | Team plan |
| Intercom, Freshdesk, Gong, app reviews | your own keys | Team plan |
| Usage analytics | ✅ | Team plan |
| AI: sorting, drafts, Ask, summaries | no | ✅ (50 actions a month on Free) |
| Crumb Line, topics, background reviewer, Fix with AI | no | Team plan |
| Auto-fix | no | Growth plan |
| Session replay | no | Growth plan |
| Single sign-on, SCIM, health data protection | Enterprise license | Enterprise plan |

Self-host is free and AGPL. The hosted tier is live at **[crumb-app.localhostlabs.net](https://crumb-app.localhostlabs.net)** (the marketing site is [crumb.localhostlabs.net](https://crumb.localhostlabs.net)). It runs the same source built as the `cloud` edition, plus the API keys we hold so you don't have to.

**Build-time edition vs. runtime tier**: two distinct knobs:
- **`CRUMB_EDITION`** (build-time, default `community`) decides *what compiles in*. The `community` build physically excludes the cloud-only code (the Stripe billing UI and webhook, the session-replay APIs, the `stripe` SDK and the cloud AI client), so the self-host image never ships them (those routes 404). The `cloud` build includes everything. Build with `pnpm --filter dashboard build:community` (default) or `build:cloud`.
- **`CRUMB_TIER`** (runtime, default self-host) decides *behavior within the cloud edition*: per-workspace plan gating, managed creds, etc.

The cloud-only route source lives in `apps/dashboard/ee/` (**licensed under Business Source License 1.1**: see [`apps/dashboard/ee/LICENSE`](./apps/dashboard/ee/LICENSE) for details; automatically converts to AGPL-3.0 on June 21, 2030) and is overlaid into the build by `apps/dashboard/scripts/apply-ee.mjs`: `build:cloud` copies it into `app/`, `build:community` strips it. `pnpm dev` builds the cloud edition so you get every feature locally; the SDK swap relies on webpack, so a Turbopack `next dev --turbo` would behave as cloud regardless.

**Two kinds of runtime gating** (within the cloud edition, see `lib/tier.ts` + `lib/entitlements.ts`):
- **Capability-gated**: integrations and managed email unlock on *credentials present*. A self-hoster who registers their own OAuth app / SMTP relay gets them; Cloud just pre-supplies the creds.
- **Plan-gated (Cloud-only)**: AI clustering/ticket drafts and Session Record require `CRUMB_TIER=cloud` **and** a workspace plan that includes them. On Cloud, the workspace's Stripe subscription drives this: `plan_id` (`free` | `team` | `growth`) comes from the price's `lookup_key`; **Free** has Slack and a small AI allowance, an active sub on **Team** adds integrations, Crumb Line, topics, the background reviewer, Fix with AI and a larger allowance, **Growth** adds auto-fix and Session Record. A BYO key does *not* unlock these on self-host, by design, they're the paid differentiators.

To run as Cloud yourself (e.g. for the hosted deployment):

```bash
CRUMB_TIER=cloud
RESEND_API_KEY=re_xxxxxxxxxxxx
CRUMB_EMAIL_FROM="Crumb <noreply@crumb.localhostlabs.net>"
CRUMB_STORAGE_PROVIDER=postgres   # share attachment + replay bytes across instances via the DB
STRIPE_SECRET_KEY=sk_live_xxx     # billing — plans drive feature entitlements
STRIPE_WEBHOOK_SECRET=whsec_xxx   # prices: set lookup_key per price to
                                  # team_monthly|team_annual|growth_monthly|growth_annual
AISTACK_API_KEY=xxx               # AI features: clustering, ticket drafts, Ask (Cloud only)
# AISTACK_BASE_URL / AISTACK_MODEL  # optional — override the OpenAI-compatible endpoint / model
# AISTACK_EMBEDDINGS_MODEL          # optional, must return 1024-dim (or MRL-truncatable) vectors
# AISTACK_REASONING_EFFORT=none     # optional, sent as reasoning_effort (turns Qwen3.5 thinking off on Ollama)
# AISTACK_FALLBACK_BASE_URL / AISTACK_FALLBACK_API_KEY / AISTACK_FALLBACK_MODEL
#                                   # optional second chat server, tried when the first is busy or down
#                                   # (embeddings never fail over: two models' vectors don't mix)
# AISTACK_CONCURRENCY=1             # AI requests in flight at once; the rest wait in a FIFO queue
# AISTACK_QUEUE_DEADLINE_MS=600000  # how long a request at the front keeps retrying busy/down servers
# AISTACK_TIMEOUT_MS                # per-attempt timeout (default 120000 chat, 60000 embeddings)
# Slack / Linear / Jira / GitHub OAuth-app credentials as added later
```

### Storage

Attachments (and, on Cloud, Session Record chunks) go where `CRUMB_STORAGE_PROVIDER` says:

- **`postgres`** (the Docker Compose default): the bytes live in the `storage_blobs` table, so they survive container recreates, every instance sees them, and `pg_dump` backs them up with everything else. They're stored base64-encoded, about a third larger than the file. That's fine at the 10 MB upload cap, but attachments do grow the database and its dumps. Multi-instance Cloud requires it.
- **`local`** (the default for `pnpm dev`): files under `CRUMB_STORAGE_DIR` (default `.crumb-uploads` in the dashboard's working directory). In a container that directory is inside the container, so every recreate (which every upgrade does) deletes the files. Use `local` in Docker only with `CRUMB_STORAGE_DIR` on a mounted volume, and back that directory up alongside the database.

If you run the image without the bundled compose file, set `CRUMB_STORAGE_PROVIDER=postgres` yourself; the container logs a warning on every start while files would land on its own disk. Upgrading an install that kept files on the container's disk: see DEPLOY.md "Update to a new version".

### Email delivery

Magic-link emails (and the rest of the transactional emails) route through a pluggable provider. By default Crumb logs them to stdout, which is fine for development but does not deliver anything. Two real-provider options ship today.

**SMTP**: works against Postmark, SendGrid, SES, Mailgun, or self-hosted Postfix. Free on both tiers; bring your own relay credentials:

```bash
CRUMB_EMAIL_PROVIDER=smtp
SMTP_HOST=smtp.postmarkapp.com
SMTP_PORT=587            # 465 for implicit TLS
# SMTP_SECURE=true       # set when using 465
SMTP_USER=your-token
SMTP_PASS=your-token
CRUMB_EMAIL_FROM="Crumb <crumb@yourdomain.com>"
```

**Resend** (Cloud-only): managed; we hold the API key:

```bash
CRUMB_TIER=cloud
CRUMB_EMAIL_PROVIDER=resend
RESEND_API_KEY=re_xxxxxxxxxxxx
CRUMB_EMAIL_FROM="Crumb <crumb@yourdomain.com>"
```

Any sender domain you use must have SPF/DKIM set up at the provider first or messages won't deliver.

Crumb starts at most `CRUMB_EMAIL_SENDS_PER_SEC` emails a second (default 2, Resend's default limit), shared by digests, alerts and announcements, and retries a Resend 429 after its `Retry-After`. Raise it to match your provider's limit; with several dashboard processes on one account, split the limit between them.

### Inbound email replies

When a vendor replies to a thread, the customer gets an email sent as `<Workspace> via Crumb`. Without inbound wiring, it goes out from `noreply@` on your `CRUMB_EMAIL_FROM` domain. To let customers reply by email and land back on the thread:

```bash
CRUMB_INBOUND_DOMAIN=reply.yourdomain.com
CRUMB_INBOUND_SECRET=optional_shared_secret   # protects the webhook
```

The dashboard exposes `POST /api/v1/inbound/reply` accepting a generic JSON shape (`{ to, from, text, subject?, message_id? }`). Always send `message_id` (the email's Message-ID): it's how a provider's retry is recognized, so the reply isn't posted twice. Point your provider's inbound parser at that endpoint (Resend Inbound, SendGrid Inbound Parse, Postmark, or a Mailgun route all work). The Reply-To on every notification is `reply+<shortId>.<token>@<CRUMB_INBOUND_DOMAIN>`, signed with the workspace's signing secret.

**Forward-to-capture.** A second inbound flow turns forwarded mail into feedback: point a parser at `POST /api/v1/inbound/email` and any message sent (or forwarded) to your capture address lands as a **pending capture**: a triable item you confirm onto an account or discard, rather than a reply on an existing thread. Same `CRUMB_INBOUND_DOMAIN` / `CRUMB_INBOUND_SECRET` wiring.

### Subscription billing (Cloud)

Crumb Cloud monetizes via Stripe. The community (self-host) edition omits billing entirely: the `/settings/billing` page and the Stripe webhook aren't compiled in (they live in `apps/dashboard/ee/`), the Billing nav item is hidden, and the `stripe` SDK is excluded from the bundle. Build the `cloud` edition (`CRUMB_EDITION=cloud`) to get them.

To wire Stripe on a Cloud deployment:

```bash
CRUMB_TIER=cloud
STRIPE_SECRET_KEY=sk_live_…       # or sk_test_… in test mode
STRIPE_WEBHOOK_SECRET=whsec_…     # from "Add endpoint" in the Stripe dashboard
# Optional:
STRIPE_PORTAL_RETURN_URL=https://crumb-app.localhostlabs.net/settings/billing
```

Create one product with **four prices** and set each price's `lookup_key` to `team_monthly`, `team_annual`, `growth_monthly`, and `growth_annual`. Checkout resolves the right price by `(plan, interval)`; the webhook maps the key's prefix (`team`/`growth`) onto `plan_id`. Enable **Stripe Tax** (`automatic_tax`) since Crumb is the merchant of record on the Stripe-direct path.

Then point a Stripe webhook endpoint at `/api/v1/stripe/webhook` and subscribe to:

- `customer.subscription.created`
- `customer.subscription.updated`
- `customer.subscription.deleted`
- `invoice.payment_failed`

The handler keeps each workspace's `plan_id`, `subscription_status`, `seats`, `current_period_end` in sync with Stripe. New customers self-serve via **`/signup`** (Cloud-only; email-verified, creates a free workspace), then workspace admins pick a plan + interval on **`/settings/billing`** to land on a Stripe-hosted Checkout, and **Manage subscription** opens the Customer Portal for invoices, card updates, or cancellation. Identity/entitlement gates that depend on plan live behind `isActiveStatus()` in `apps/dashboard/lib/stripe.ts`.

### Rate limiting

Public-API POST endpoints (`/api/v1/items`, `/api/v1/items/[shortId]`, `/api/v1/uploads`, `/api/v1/inbound/reply`) are rate-limited per source IP using an in-memory token bucket. Defaults:

```bash
CRUMB_RATE_LIMIT_CAPACITY=60          # tokens per bucket
CRUMB_RATE_LIMIT_REFILL_PER_SEC=1     # tokens per second
```

Exhausted buckets return `429 rate_limited` with a `Retry-After` header. Sign-in links are limited separately: 5 an hour per address, and 200 an hour per IP (enough for a whole office or VPN behind one address, low enough to stop spraying); a limited request still looks sent (so nobody can probe for accounts) and leaves a `sign-in link rate limited` log line. An IPv6 caller counts as its /64 network. The limiter is process-local, fine for single-VM self-host. Cloud multi-instance swaps in a Redis-backed implementation behind the same helper.

The source IP is read from `CF-Connecting-IP`, then `X-Real-IP`, then the last `X-Forwarded-For` hop, and the first two are trusted as sent. So keep the app reachable only through the Cloudflare Tunnel (leave `DASHBOARD_BIND` at `127.0.0.1`). Behind your own proxy instead, have it overwrite both headers with the client address (nginx: `proxy_set_header X-Real-IP $remote_addr;` and `proxy_set_header CF-Connecting-IP $remote_addr;`), or a client can claim a fresh IP on every request.

### Connecting integrations (one-click on Cloud)

Slack, Linear, Jira, and GitHub all connect through a **single central OAuth app per provider**, read
from env. There's no per-workspace app to register. So on **Crumb Cloud** (where we set those env vars
once) connecting takes one click: a workspace admin opens **Settings → Connections**, clicks
*Connect*, approves on the provider, and lands back connected. **Self-host is BYO**: each operator
registers their own provider apps and sets the same env vars (per-provider stanzas below). Connecting
is gated to workspace admins, and on Cloud all but Slack require the Team plan.

**Redirect URL:** every OAuth callback is `{origin}/api/integrations/<provider>/callback`.
By default the origin is inferred from the request (`x-forwarded-host`). Behind a proxy/load balancer
that's brittle, so set **`CRUMB_APP_URL`** to the dashboard's public origin (e.g.
`https://app.yourdomain.com`). It becomes the canonical origin for all provider callbacks (precedence:
`CRUMB_APP_URL` → per-provider `*_REDIRECT_URL` → request host). Register that exact callback URL in
each provider's app. If a connect attempt can't proceed (provider not configured, plan required, not an
admin), the Connect button now shows the reason inline instead of silently doing nothing.

### Slack notifications

Workspace admins can connect Slack from **Settings → Connections** so teammates get their real-time alerts as Slack DMs instead of email: a customer replies, someone @mentions them in an internal note, new feedback comes in, a request is assigned to them, or a linked Linear, Jira or GitHub ticket is marked done. Under **Settings → Notifications** each member picks which alerts they get and whether they come by email or Slack; Slack falls back to email if the lookup or DM send fails, so no alert is silently dropped.

Cloud comes with a Slack app registered. Self-host needs to bring its own, set:

```bash
SLACK_CLIENT_ID=...
SLACK_CLIENT_SECRET=...
SLACK_SIGNING_SECRET=...
```

Then register a Slack app at [api.slack.com/apps](https://api.slack.com/apps) with bot scopes `chat:write`, `im:write`, `users:read`, `users:read.email`, `app_mentions:read`, `commands`, `reactions:read`, `channels:history`, `groups:history`, `channels:read`, `groups:read` (the list in `apps/dashboard/lib/slack/install.ts`, also shown in the setup details under **Settings → Connections**) and redirect URL `{dashboard origin}/api/integrations/slack/callback`. `SLACK_SIGNING_SECRET` (from the app's Basic Information) verifies the request signature on the `/crumb` command and the events endpoint. Optional: `SLACK_REDIRECT_URL` if the dashboard sits behind a proxy that mangles `x-forwarded-host`; `CRUMB_OAUTH_STATE_SECRET` if you want a dedicated HMAC key for the OAuth `state` of every provider (otherwise it falls back to `CRUMB_INBOUND_SECRET`, then the first provider client secret that's set).

Slack user lookups are by email. Each workspace member is matched once to their Slack `user_id` and cached on first DM. Failed lookups (member's Slack email doesn't match their Crumb email) are retried after 24h.

**Log a Slack message.** Two ways to turn a message into Crumb feedback without retyping it. The **Log to Crumb** message shortcut (on a message's ⋮ menu) opens the `/crumb` form filled from the message: its first line as the title, its text as the details, and the author's email and account when Crumb knows them. A **:crumb:** reaction files the message as a capture waiting in the inbox for triage. Both keep the message's permalink, author and channel, and both work in Slack Connect channels, where the author is often the customer. Only your teammates can use them (the same rule as `/crumb`). To enable them on a self-hosted Slack app: under **Interactivity & Shortcuts**, add a message shortcut with callback ID `crumb_log_message`; under **Event Subscriptions**, subscribe to the `reaction_added` bot event; add a custom emoji named `crumb` to your Slack workspace; and invite the Crumb bot to the channels you want to log from. The extra scopes mean workspaces connected before this shipped must re-connect from **Settings → Connections**.

**Request sizing (@mention).** On Cloud, Crumb sizes incoming requests right in Slack. @mention the bot on any message in a channel it belongs to and it replies privately to whoever mentioned it (in the thread when the mention is in one) with the request restated, the requester's account and its ARR, similar open requests and their combined ARR at stake, and a rough T-shirt scope (S/M/L/XL) grounded in your connected GitHub repo's README + file tree, with a confidence level. It reads only (nothing is written to the inbox) and degrades gracefully: no account match, no repo, or AI unavailable each produce a plain note rather than a wrong answer. Because the reply shows ARR and other accounts' requests, it answers only your teammates: the person mentioning it must be in the Slack workspace that installed Crumb and have the same email as a member of your Crumb workspace (anyone else gets a one-line refusal). The requester's account comes from the mentioner's email when it belongs to an account contact. A teammate's usually doesn't, so Crumb then matches the account the message names ("Acme wants SSO"). Every reply, in any channel, is visible only to the person who mentioned the bot. To enable it, add the `app_mentions:read` bot scope, then turn on **Event Subscriptions** with the Request URL `{dashboard origin}/api/integrations/slack/events` (the endpoint answers Slack's one-time challenge on save) and subscribe to the `app_mention` bot event. Because it adds a scope, workspaces connected before this shipped must re-connect from **Settings → Connections** to grant it. Self-host builds answer the webhook but post a "needs Cloud AI" note; the sizing itself is Cloud-only.

**Microsoft Teams.** Teams uses an incoming-webhook URL rather than OAuth: paste a channel's webhook under **Settings → Connections** and Crumb posts the same close-the-loop events as Adaptive Cards. The `Test` button sends a sample card so you can confirm the wiring before going live.

### Engineering integrations

Push Crumb items out as **Linear / Jira / GitHub** tickets from the thread sidebar. One request can have several tickets. Ticket status comes back by webhook. When a tracker says a ticket is done, Crumb flags the request, and a teammate confirms Shipped. In Linear and Jira, Crumb also keeps a comment on the ticket with the customers who asked and their ARR. An admin can turn that off or choose the fields. An admin can also map statuses so that Crumb moves the ticket; this is off by default. On Cloud with `AISTACK_API_KEY` set, the modal also offers **Suggest with AI**: drafts a title + body matched to your team's voice using up to 10 recent ticket titles from the target, plus (if a GitHub repo is connected on the workspace) the repo's README + top-level tree as project context for any provider's draft.

Cloud comes with these three apps registered. Self-host BYO. See `apps/dashboard/.env.local.example` for the full env stanzas; the short version:

- **Linear**: register an OAuth app at `linear.app/settings/api` → `LINEAR_CLIENT_ID` / `LINEAR_CLIENT_SECRET` (+ optional `LINEAR_WEBHOOK_SECRET`). Redirect URL: `{dashboard origin}/api/integrations/linear/callback`.
- **Jira**: register a 3LO app at `developer.atlassian.com` with scopes `read:jira-work write:jira-work read:jira-user offline_access` → `JIRA_CLIENT_ID` / `JIRA_CLIENT_SECRET` (+ `JIRA_WEBHOOK_SECRET`). Atlassian's per-tenant `cloud_id` is discovered automatically + re-checked on every token refresh so reinstalls against a different site don't silently 404. **Cloud** also needs the `manage:jira-webhook` scope on the app (add it before deploying, or Jira connect fails at consent): each connection registers its own status webhook, kept alive by the maintenance cron, and the shared `JIRA_WEBHOOK_SECRET` webhook is refused there. Jira connections made before that must reconnect once to keep status sync. Self-host keeps the manual webhook below.
- **GitHub**: register a GitHub App (not an OAuth App) at `github.com/settings/apps` with permissions `Issues:rw + Contents:r + Metadata:r` and the `Issues` event → `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY` (PEM), plus `GITHUB_WEBHOOK_SECRET`. Installation tokens are minted per-call from the App's JWT and cached in module memory for 50 minutes. Also set `GITHUB_APP_CLIENT_ID` / `GITHUB_APP_CLIENT_SECRET` (the App's client ID and a client secret) and turn on **Request user authorization (OAuth) during installation**: Crumb then checks that the person finishing the install can access that installation. Required on Cloud: without them no installation binds. On self-host, without them Crumb only accepts an installation created or updated in the last 10 minutes, so reconnecting an older one means reinstalling the App on GitHub.

Webhook URLs (configure inside each provider's app settings):

```
{dashboard origin}/api/integrations/linear/webhook
{dashboard origin}/api/integrations/jira/webhook
{dashboard origin}/api/integrations/github/webhook
```

ServiceNow and Azure DevOps (beta) connect from the same page. Crumb does not copy ticket comments or attachments, and it reads only the README and the file tree of your repo.

### Accounts, ARR and deals

Crumb prioritizes by the revenue behind a request, so every account carries an ARR value. Connect **HubSpot** or **Salesforce** under **Settings → Connections** and Crumb pulls your companies/accounts and their ARR, then matches incoming feedback to the right account. On Cloud it needs the Team plan. On self-host, register your own app:

- **HubSpot**: `HUBSPOT_CLIENT_ID` / `HUBSPOT_CLIENT_SECRET` (+ optional `HUBSPOT_ARR_PROPERTY` to preset the ARR property on self-host). Redirect URL `{dashboard origin}/api/integrations/hubspot/callback`.
- **Salesforce**: `SALESFORCE_CLIENT_ID` / `SALESFORCE_CLIENT_SECRET` (+ `SALESFORCE_LOGIN_URL` for a sandbox / My Domain). Redirect URL `{dashboard origin}/api/integrations/salesforce/callback`.

After connecting, an admin picks the CRM field that holds ARR (any number or currency field) on the integration's card. Nothing is assumed: the stock annual-revenue field is the customer company's own revenue, not what it pays you, so until a field is picked only account names sync. Line up fields under **Settings → Customer matching**. Connect-time sync and the **Sync now** button work immediately; to keep ARR fresh, hit `POST /api/v1/internal/crm-sync` on a schedule (header `X-Crumb-Sweep-Secret`, every hour for Salesforce). ARR you set by hand is marked manual, and a sync does not overwrite it.

Salesforce also syncs parent accounts, contacts, renewal dates and opportunities. Install the [Crumb app for Salesforce](https://login.salesforce.com/packaging/installPackage.apexp?p0=04tgL000000pzmDQAQ) to send requests back as records and to show them on Account, Opportunity and Case pages ([source](integrations/salesforce/README.md)). HubSpot is read-only.

ARR can also come from Stripe or Intercom (both in beta), from a CSV file, or from an `arr` claim in the signed widget token.

### AI roadmap suggestions

Once a workspace has at least one roadmap item, Crumb Cloud can auto-suggest which roadmap item new feedback belongs to. Vendors review the guess inline: one click accepts, one click dismisses. Cloud-only; self-host stays untouched.

```bash
CRUMB_TIER=cloud
AISTACK_API_KEY=xxxxxxxxxxxxxxxxxxxx
```

Behaviour:
- **On every new item**: `POST /api/v1/items` fires a background classification against the workspace's non-parked roadmap items. If the model picks one with confidence > 0.55, a pending suggestion is stored. The customer never waits. The API responds before the LLM call.
- **Inbox**: items with a pending suggestion show an `✨ User Management ✓ ✗` chip in the roadmap item column. Hover shows the model's one-line reason + confidence.
- **Thread sidebar**: under the roadmap item card, an "AI suggests" panel appears when nothing's set yet, same accept/dismiss controls.
- **Bulk**: select unclassified items in the inbox and choose **Group selected** to batch-classify (capped at 25 per click to keep costs bounded).

Runs on **aistack**: an OpenAI-compatible endpoint serving an open-weight model (`qwen-35b-8bit` by default); point `AISTACK_BASE_URL` / `AISTACK_MODEL` at your own inference host to use a different one. Accepted/dismissed history is kept so a later model rerun can supersede an earlier dismissal.

### Ask your feedback

Ask a plain-English question across your feedback and get an answer grounded in the actual items. The question is embedded, matched against the feedback corpus by vector similarity (pgvector), and an answer is composed from the top matches with inline `[FB-N]` citations that resolve back to the source items. Questions about product usage route to your usage data instead. Cloud-only; needs `AISTACK_API_KEY` and the pgvector-enabled Postgres image (`pgvector/pgvector:pg16`).

### Reports, usage analytics and churn signals

**Reports** (`/insights`) shows median loop time (submission → outcome), open loops and the ARR behind them, first-response time, volume by status, a 12-week trend, and volume by account ARR tier. Stream product usage in via `POST /api/v1/usage-events` (`crumb.track()` from the widget) and accounts that go quiet or trend negative surface as **at-risk** churn signals. Export a per-account, QBR-style CSV with the page's **Export** button (`/insights/export`, signed-in session). The non-AI metrics run on self-host; the AI-enriched churn/sentiment signals need a Cloud Team plan.

### Page logs

Every request from the widget carries what the page logged before the customer wrote in, whatever its type. The request shows it under **Logs**, with a filter for errors, console and network. The form tells the customer that the logs go with their feedback.

- **Console:** `log`, `info`, `warn`, `error` and `debug` calls.
- **Network:** method, URL, status and timing of each `fetch` and XHR request, and of the scripts, styles, images and fonts the page loaded. Requests from before the widget loaded show as `FETCH` without their method. Request and response bodies, headers, cookies and the widget's own requests are never included.
- **Errors:** uncaught errors and rejected promises, with the first lines of the stack.

The logs stay in the tab's memory until the customer sends. One request carries at most the last 250 console lines and 250 requests, up to 100 KB, and a line is cut at 1,000 characters. Email addresses, card numbers, numbers of 8 or more digits, bearer tokens, JWTs, common API keys, and values with a secret-looking name (`password`, `token`, `session` and similar) are replaced in the browser and again on the server. Other personal data that your own code logs is not recognized, so check what your site writes to the console.

Turn it off per embed with `data-capture-logs="false"` on the widget `<script>` tag (`data-capture-errors="false"` still works). Workspaces with health information protection never receive or keep page logs. Logs are deleted with their request, or sooner with a **Page logs** rule in **Settings → Privacy and AI → Retention**. No AI feature reads them. In your browser's own console, the widget shows as the source of console lines, because it passes them on.

### Moving from Canny, Featurebase or UserVoice

**Settings → Customer matching → Import requests** takes the CSV export from your old tool. Crumb finds the columns by their usual names (title, details, author email, company, status, votes), files each request under the author's account, maps the status, and adds the vote count to the request. Rows without a title or an author email are skipped. Imported requests email nobody.

### Account digests

Off by default. An admin turns them on in **Settings** (weekly or monthly). Each customer account then gets a recap of its widget requests: what shipped in the period, what's in progress and what's planned. It goes to the account's people who sent feedback through the widget and still take status email, and skips accounts with nothing to report. "Only when there's news" (on by default) skips an account none of whose requests changed status during the period. It runs from the daily digest cron (`POST /api/v1/internal/digest`).

### Session record (Cloud)

When a customer drops feedback through the widget, Crumb Cloud can attach a video-like replay of the last few minutes of their session, so the vendor sees what they were actually doing, not just what they wrote. Built on [rrweb](https://github.com/rrweb-io/rrweb) (MIT). Cloud-only.

Enable per-workspace at **Settings → Connections → Session record**. When on, the widget injects a second small bundle (`/widget-record.js`) after `/me` resolves; the launcher itself stays lean. Captured chunks flush every ~5s via `fetch`, with a `sendBeacon` final-flush on `pagehide`.

What a replay contains, exactly:
- Nothing leaves the browser until the customer turns on **Record my session** in the widget. From page load the recorder keeps only the last ~2 minutes in memory (never stored or sent); turning it on sends those minutes and records on, so the replay shows the moment before they opened the form. The choice is remembered for that tab and that customer; turning it off stops recording and drops what's in memory, and keeps it off until they turn it on again.
- The page's DOM as rendered (snapshot and changes), mouse movement, clicks, scrolling, the page URL (secret-looking query and fragment values redacted, as for requests below), browser user agent, and viewport and screen size.
- For each `fetch` / XHR request the page makes: method, URL, status and timing. Query-string values whose names look secret (`password`, `token`, `secret`, `auth`, `…key`, `session`, `signature`, `code` and similar) are replaced with `[redacted]`, and `user:pass@` credentials are dropped. Crumb's own API calls aren't captured.
- **Headers, payloads and responses** of those requests, each body up to 10,000 characters and up to 500 requests. The replay's Network panel shows them and highlights each request as it plays. Values with a secret-looking name (`Authorization`, `Cookie`, `password`, `token` and similar) and emails, card numbers, US social security numbers, bearer tokens, JWTs and common API keys are replaced in the browser and again on the server, with the workspace's own redaction rules on top. Names, addresses, phone numbers and secrets under an ordinary field name are **not** recognized. Browsers don't let a page read the `Cookie` header or the headers they add themselves (`User-Agent`, `Origin`), and for another site's response only the headers that site exposes. Bodies that aren't text, streams, and bodies over 500 KB show as a note.
- To leave headers, payloads and responses out, set `data-record-network-bodies="false"` on the widget `<script>` tag. The widget's consent text says which of the two applies.
- Values typed into `<input>`, `<textarea>` and `<select>` fields are masked, password and email fields included. Text in rich-text editors (`contenteditable`) and hidden-input values are page markup and record as-is; add `class="crumb-mask"` (text) or `class="crumb-block"` (whole element) to keep them out.
- The Crumb widget itself is blocked from recording (no recursive UI).
- Vendors can opt out customer-side via `class="crumb-block"` (skip whole subtree) or `class="crumb-mask"` (mask text).

Cost guard-rails (capped per session):
- 10 MB of events
- 5,000 events
- 30 minutes

The recorder stops itself client-side at each cap; the server returns 413 if exceeded. A session is linked to the feedback item when the customer submits with consent on, even if its first chunk lands a moment later. Sessions that were never linked, and linked ones that never received a chunk, are swept. **Replays are deleted after 30 days by default**, enforced by the cleanup sweep below. Set `CRUMB_REPLAY_RETENTION_DAYS` (with `_FREE` / `_TEAM` / `_GROWTH` overrides, which win) to change the window; `0` keeps replays forever.

**CSP gotcha:** if the customer's site uses `script-src 'self'`, the recorder script tag won't load. Allow your Crumb origin in `script-src` to enable session record on that site.

**Pruning orphan sessions:** sessions where the customer never submitted feedback sit around indefinitely without a sweep. Set `CRUMB_INTERNAL_SWEEP_SECRET=<random>` and POST to `/api/v1/internal/replay-sweep` with header `X-Crumb-Sweep-Secret: <random>` from your cron. Defaults: prune `item_id IS NULL` sessions older than 24h, 500 rows per call. Response includes `{ deletedSessions, deletedChunks, releasedBytes }`.

### Try the embed widget

Open **http://localhost:3000/widget-demo.html**, a sample app with the Feedback button in the bottom corner.

Customer side (in the widget):
1. Click **Feedback** and send a bug, an idea or a question.
2. "See your feedback" opens the list of requests.
3. Click any item to read the thread, see vendor replies, and reply back inline.

Vendor side (in the dashboard):
4. Reload **/inbox**: the new item is at the top. Click in.
5. Type a reply or move it through the status flow.
6. Reload the widget. The vendor reply is now visible to the customer.

To embed it in your own product:

```html
<script src="https://your-crumb-host/widget.js"
        data-workspace="southbeam"
        data-user-email="user@theircompany.com"
        data-user-name="User Name"
        data-account-name="Their Company"
        defer></script>
```

(For trusted identity, pass a signed `data-user-jwt` instead of the plain `data-*` attributes; the API then trusts only the JWT's claims. **On Cloud the signed JWT is required**: the API rejects plain `data-*` identity with `401 jwt_required`; self-host still accepts plain attributes as a fallback.)

In a single-page app, drive identity from JavaScript: `crumb.identify({ jwt })` after sign-in, `crumb.shutdown()` on sign-out, and `crumb.onTokenExpired(cb)` to hand the widget a fresh token when one expires. `data-app-version` (or `crumb.setContext({ app_version })`) sends your build with each new request, `data-locale` sets the widget's language, and `data-page-details="false"` sends only the page's path with a request, not its title, query string or referrer. On Cloud with AI on, customers can record a voice note that fills in the form for them; `data-voice="off"` hides that button. **Settings → Widget → Install** has copy-paste snippets for these and for `crumb.open()` and `crumb.onUnread()`.

### Public roadmap and changelog pages

A workspace can also publish two read-only pages that anyone with the link can open, no sign-in needed: `/<workspace-slug>/roadmap` (public roadmap items in Now, Next and Later, plus the ones that shipped lately) and `/<workspace-slug>/changelog` (changelog entries published as public). They never show customer names, accounts, feedback or counts. Both are off by default. An admin turns them on under **Settings → Widget → Look and feel → Public pages**, which then shows the two links to share. While they're off, both pages 404 and nobody who follows them is emailed. A workspace whose slug is one of Crumb's own paths (`inbox`, `settings` and so on) can't serve them.

Visitors can follow by email: one roadmap item from the roadmap (emailed when it moves) or every update from the changelog (emailed when a public entry is published). Follows are double opt-in. The form only mails a confirmation link, valid for 7 days, and nothing else is sent until it's clicked. Every update has an unsubscribe link (one-click in mail clients too) that stops all of that workspace's public updates to the address. The `replay-sweep` [maintenance job](#maintenance-cron) forgets follows left unconfirmed or unsubscribed once their confirmation link lapses.

### Public API

| Method | Path                                  | What it does                                     |
| ------ | ------------------------------------- | ------------------------------------------------ |
| `POST` | `/api/v1/items`                       | Create an item; auto-creates account + user      |
| `GET`  | `/api/v1/items?workspace&email`       | List the calling customer's submissions          |
| `GET`  | `/api/v1/items/[shortId]?workspace&email` | Read a thread (only if the caller submitted it) |
| `POST` | `/api/v1/items/[shortId]`             | Customer reply on a thread                       |
| `GET`  | `/api/v1/roadmap?workspace&email`     | Public roadmap, grouped Now / Next / Later / Shipped (with `lane` and `shipped_at`) |
| `GET`  | `/api/v1/me?workspace&email`          | The calling customer's identity + workspace meta |
| `POST` | `/api/v1/uploads`                     | Upload an attachment                             |

All endpoints CORS-enabled (`Access-Control-Allow-Origin: *`) until auth narrows it down per-workspace.

The full reference (customer API, MCP server, outgoing webhooks and operator endpoints, with request and response shapes) is in [docs/API.md](docs/API.md).

**MCP server.** AI assistants (ChatGPT, Claude, Cursor, any MCP client) can work in Crumb over the Model Context Protocol at `{dashboard origin}/api/mcp`. On Crumb Cloud, Claude users can connect [Crumb Feedback](https://claude.ai/directory/connectors/crumb-feedback) from Claude's directory. For ChatGPT or a self-hosted Crumb, add that address and sign in. For other clients, create a key under **Settings → API keys** and send it as `Authorization: Bearer <key>`; the key acts as the teammate who created it. Tools and limits: [docs/API.md](docs/API.md#mcp-server).

### Try the create endpoint directly

The embedded widget will POST to `/api/v1/items`. You can hit it manually right now:

```bash
curl -X POST http://localhost:3000/api/v1/items \
  -H "Content-Type: application/json" \
  -d '{
    "workspace_slug": "southbeam",
    "account_user_email": "you@yourco.com",
    "account_user_name": "You",
    "account_name": "Your Co",
    "type": "idea",
    "title": "A short title",
    "body": "Optional longer body"
  }'
```

Reload `/inbox` and the item is there. Click in to reply or move it through the status flow.

### Useful commands

| Script             | What it does                                      |
| ------------------ | ------------------------------------------------- |
| `pnpm dev`         | Next.js dev server                                |
| `pnpm build`       | Next.js production build                          |
| `pnpm db:up`       | Start the Postgres container                      |
| `pnpm db:down`     | Stop the Postgres container (data persists)       |
| `pnpm db:migrate`  | Apply SQL migrations (needs `DATABASE_URL`)       |
| `pnpm db:generate` | Write a migration after editing the schema        |
| `pnpm db:seed`     | Reseed sample data (wipes existing rows first)    |
| `pnpm db:studio`   | Open Drizzle Studio against the local DB          |
| `pnpm widget:build`| Build the embed widget bundle                     |
| `pnpm widget:dev`  | Rebuild the widget on save (esbuild watch)        |

## Self-host

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/vladharl/crumb)

The Render button deploys the published community image with a managed Postgres, from `render.yaml`. Render asks for `CRUMB_APP_URL`, then the setup link below appears in the service's logs.

The whole stack (Postgres, the dashboard and the widget bundle) runs from one compose file. From a fresh checkout:

```bash
docker compose up -d --build
```

This builds the dashboard image, brings Postgres up, waits for it to be healthy, then starts the dashboard. The container runs SQL migrations on each startup before booting the server.

**First run.** Sign-in is invite-only, so the first admin comes from a one-time setup link:

1. While the database has no workspace, the dashboard prints a setup link to its logs on every start, in a box headed "Crumb first run". Read it with `docker compose logs dashboard`.
2. Open the link and create your workspace and admin account. You're signed in when you finish. The link works once and expires after 60 minutes. For a fresh one, run `docker compose exec dashboard node packages/db/dist/cli.mjs setup-link`.
3. Invite teammates from **Settings → Team & roles**.

The link is built from `CRUMB_APP_URL`. When that's unset (as on a local run without a `.env`) you get only the `/onboard?token=…` path, so open it on your dashboard's address, e.g. `http://localhost:3000/onboard?token=…`. Once a workspace exists, nothing more is printed and `/onboard` without a link sends visitors to sign in.

Configure it with a `.env` file next to `docker-compose.yml` (start from `.env.example`). Compose passes every variable in it to the dashboard container, so any setting documented in `apps/dashboard/.env.local.example` works there. Your shell environment only fills in the compose file's own `${...}` values (ports, the build arg and the defaults below); it doesn't otherwise reach the container. Compose-level defaults:

| Var                    | Default        | What it does                                                |
| ---------------------- | -------------- | ----------------------------------------------------------- |
| `POSTGRES_USER`        | `crumb`        | Postgres role                                               |
| `POSTGRES_PASSWORD`    | `crumb`        | Postgres password                                           |
| `POSTGRES_DB`          | `crumb`        | Postgres database name                                      |
| `POSTGRES_PORT`        | `5432`         | Host port for Postgres                                      |
| `DASHBOARD_PORT`       | `3000`         | Host port for the dashboard                                 |
| `CRUMB_TIER`           | `self_host`    | Runtime tier (`cloud` only for the hosted product)          |
| `CRUMB_STORAGE_PROVIDER` | `postgres`   | Where attachments live; see [Storage](#storage)             |
| `CRUMB_SKIP_MIGRATIONS`| _(unset)_      | Set to `1` to skip the migrate step on container startup    |
| `CRUMB_EDITION`        | `community`    | **Build arg** (not runtime): `community` self-host build or `cloud`. See [Self-host vs. Crumb Cloud](#self-host-vs-crumb-cloud) |

`CRUMB_EDITION` is consumed at `--build` time (passed through to the Dockerfile by `docker-compose.yml`), so changing it requires a rebuild: `CRUMB_EDITION=cloud docker compose up -d --build`. The default community build omits the Stripe-billing and session-replay routes and their SDKs.

To seed sample data into a fresh self-hosted deploy:

```bash
docker compose exec dashboard sh -c "node packages/db/dist/migrate.mjs && true"   # already ran via entrypoint
# Then from your host (need pnpm available):
DATABASE_URL=postgres://crumb:crumb@localhost:5432/crumb pnpm db:seed
```

To use your own managed Postgres (it needs the `vector` extension), replace `DATABASE_URL` under the dashboard service in `docker-compose.yml`, which otherwise derives it from the `POSTGRES_*` values, and remove the `postgres` service and the dashboard's `depends_on`. A `DATABASE_URL` in `.env` doesn't override it.

The hosted tier is live at [crumb-app.localhostlabs.net](https://crumb-app.localhostlabs.net), running the same code with auth, billing, and the AI features layered on top.

### Health information (HIPAA)

Teams that handle protected health information run Crumb on their own infrastructure. Enterprise adds Safe Harbor redaction, OCR on screenshots, a sealed vault and PHI reports. Setup and your side of the deployment: [docs/HIPAA.md](docs/HIPAA.md).

### Health checks

Two probes for load balancers / orchestrators:

- `GET /api/health`, **liveness**: always `200 {ok:true}` while the process is up. Restart the container if this fails.
- `GET /api/health/ready`, **readiness**: `200` only when Postgres is reachable, else `503`. Route traffic only to ready instances.

The bundled `docker-compose.yml` already wires the dashboard container healthcheck to `/api/health/ready`.

### Secrets from files

Every sensitive env var also accepts a `*_FILE` companion pointing at a file whose contents are the value. The Docker/Kubernetes secrets convention. The entrypoint loads `FOO` from `FOO_FILE` at startup (for both the migrate step and the server) unless `FOO` is already set directly. Example with Docker secrets:

```yaml
services:
  dashboard:
    environment:
      DATABASE_URL: ""   # the stock compose file sets this, and a set variable wins over its _FILE
      DATABASE_URL_FILE: /run/secrets/db_url
      CRUMB_ENCRYPTION_KEY_FILE: /run/secrets/enc_key
      STRIPE_SECRET_KEY_FILE: /run/secrets/stripe_key
    secrets: [db_url, enc_key, stripe_key]
secrets:
  db_url:    { file: ./secrets/db_url }
  enc_key:   { file: ./secrets/enc_key }
  stripe_key:{ file: ./secrets/stripe_key }
```

For production, set `CRUMB_ENCRYPTION_KEY` (`openssl rand -hex 32`) so integration tokens are encrypted at rest. Set it after integrations were connected? `docker compose exec dashboard node packages/db/dist/backfill-encrypt-secrets.mjs` encrypts every integration secret already stored: Slack, Linear, Jira, HubSpot, Salesforce, Teams, customers' channel webhooks and feedback connectors. `apps/dashboard/.env.local.example` documents every variable, key rotation included.

### Backups & restore

With the compose default `CRUMB_STORAGE_PROVIDER=postgres`, Crumb keeps everything in Postgres, attachment and replay bytes included, so a single `pg_dump` is a full backup. If you switched to `local` storage, also copy `CRUMB_STORAGE_DIR`.

```bash
# Back up (compressed custom format)
docker compose exec -T postgres pg_dump -U crumb -Fc crumb > crumb-$(date +%F).dump

# Restore into a fresh DB
docker compose exec -T postgres pg_restore -U crumb -d crumb --clean --if-exists < crumb-2026-01-01.dump
```

Schedule the dump however you like (host cron, a sidecar) and ship the file off-box. Migrations are forward-only and run on startup; restoring a dump from an older release, then deploying the newer image, applies any pending migrations automatically.

### Maintenance cron

Eleven internal endpoints do scheduled work, and [DEPLOY.md](DEPLOY.md) has a crontab line for each. A small install needs these four. Set `CRUMB_INTERNAL_SWEEP_SECRET`, then `POST` to each with the header `X-Crumb-Sweep-Secret: <secret>` (they return 503 until the secret is set):

- `/api/v1/internal/replay-sweep`, hourly: prunes orphaned uploads and replay sessions, enforces replay retention, drops aged usage events (a bounded batch per run), forgets public-page follows left unconfirmed or unsubscribed once their confirmation link lapses, and on Cloud renews the Jira status webhooks.
- `/api/v1/internal/crm-sync`, every hour: refreshes accounts and ARR from a connected CRM.
- `/api/v1/internal/feedback-sync`, every 15 to 30 minutes: pulls new tickets and calls from connected feedback sources.
- `/api/v1/internal/digest`, daily: emails each teammate's daily or weekly digest (at most one per period), then embeds the items AI-entitled workspaces still lack, so dedup and Similar items cover them (Cloud).

```bash
curl -X POST -H "X-Crumb-Sweep-Secret: $CRUMB_INTERNAL_SWEEP_SECRET" \
  http://localhost:3000/api/v1/internal/replay-sweep
```

The crontab lines in DEPLOY.md read the secret from `.env`. Add the others for reply reminders, scheduled dashboards, notices to customers, Azure DevOps and ServiceNow tickets, and app reviews.

## License

Crumb is AGPL-3.0. If you offer Crumb as a service to others, the source of your fork has to stay open. Self-hosting for your own company is fully permitted.

Two parts have another license:

- The code that runs inside your product is [MIT](sdks/LICENSE), so you can put it in a closed app: the mobile SDKs (`sdks/`) and the widget (`apps/widget/`).
- `apps/dashboard/ee/` is under the [Business Source License 1.1](apps/dashboard/ee/LICENSE).
