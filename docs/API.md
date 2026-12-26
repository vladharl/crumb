# Crumb API reference

Crumb has four ways to build on it:

| Surface | Path | Who calls it | Credential |
| --- | --- | --- | --- |
| [Customer API](#customer-api) | `/api/v1/…` | The embedded widget, or your own UI and backend acting for one signed-in customer | Customer identity token (a JWT your server signs) |
| [REST API v2](#rest-api-v2) | `/api/v2/…` | Your scripts and backend, acting for your team | Workspace API key (`crumb_sk_…`) or an [OAuth](#oauth-apps) token |
| [MCP server](#mcp-server) | `/api/mcp` | AI assistants (ChatGPT, Claude, Cursor, any MCP client) working on your team's behalf | Sign in, or a workspace API key |
| [Webhooks](#webhooks) | your URL | Crumb, when something happens in your workspace | HMAC signature you verify |

[Bulk endpoints](#bulk-data-and-the-security-log) load customers, feedback and languages. [Operator endpoints](#operator-endpoints) cover inbound email, cron jobs and health checks.

**Base URL.** Every path below is relative to your Crumb origin: `https://crumb-app.localhostlabs.net` on Crumb Cloud, or whatever `CRUMB_APP_URL` is on a self-hosted install.

**Editions.** Self-host and Cloud run the same API with three differences, called out where they apply: Cloud requires a signed identity token on the customer API, session replay endpoints exist only on Cloud, and on Cloud webhook targets must resolve to public addresses.

Contents:

- [Authentication](#authentication)
- [Conventions](#conventions): errors, rate limits, CORS
- [Customer API](#customer-api)
- [Bulk data and the security log](#bulk-data-and-the-security-log)
- [Crumb Line chat](#crumb-line-chat-cloud)
- [REST API v2](#rest-api-v2)
- [OAuth apps](#oauth-apps)
- [MCP server](#mcp-server)
- [Webhooks](#webhooks)
- [Privacy (data subject requests)](#privacy-data-subject-requests)
- [SSO and SCIM](#sso-and-scim-enterprise)
- [Operator endpoints](#operator-endpoints)

---

## Authentication

### Customer identity token (customer API)

Your server signs a short-lived JWT for the customer who is signed in to your product, and the widget (or your code) sends it on every call:

```
Authorization: Bearer <jwt>
```

Crumb trusts the claims in the token, never values sent alongside it.

- **Algorithm:** HS256, signed with your workspace's signing secret. Admins can reveal and rotate it under **Settings → Widget → Install**. Rotating it invalidates every outstanding token and signed attachment link.
- **Lifetime:** keep it to about an hour. Tokens valid for more than 7 days (`exp - iat`, or `exp - now` when `iat` is absent) are rejected, as are tokens with an `iat` in the future. Clocks may differ by 30 seconds.

| Claim | Required | Meaning |
| --- | --- | --- |
| `iss` | yes | Your workspace slug. Picks the signing secret. |
| `sub` | yes | The customer's email. Identifies the person. |
| `account_name` | yes | The customer's company, e.g. `"Acme Co"`. |
| `exp` | yes | Expiry, seconds since the epoch. |
| `iat` | recommended | Issued-at, seconds since the epoch. |
| `name` | no | Display name. Defaults to the part of the email before `@`. |
| `arr` | no | What the customer's company pays you a year, in dollars, e.g. `24000`. Fills the account's ARR, so revenue-weighted views work without a CRM. A value a person typed, a CRM sync or Stripe wins over it. Anything but a number of 0 or more is ignored. |
| `role` | no | `"admin"` or `"member"` inside the customer's account. When present it is re-applied on every request, so your product stays the source of truth. When absent, the first person seen on a new account becomes its admin and everyone after is a member. |

The account and the person are created the first time Crumb sees them.

Signing in Node (the **Settings → Widget → Install** page has Node, Next.js, Python and other versions filled in with your slug):

```js
import { createHmac } from "node:crypto";

const b64url = (s) => Buffer.from(s).toString("base64url");

export function crumbToken(user) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({
    iss: "your-workspace-slug",
    sub: user.email,
    name: user.name,
    account_name: user.account.name,
    arr: user.account.annualPrice, // optional: dollars a year
    iat: now,
    exp: now + 60 * 60,
  }));
  const sig = createHmac("sha256", process.env.CRUMB_SIGNING_SECRET)
    .update(`${header}.${claims}`)
    .digest("base64url");
  return `${header}.${claims}.${sig}`;
}
```

Token errors (all `401` unless noted):

| Code | Meaning |
| --- | --- |
| `jwt_required` | Cloud only: no token was sent. |
| `invalid_token` | Not a JWT, or its payload has no `iss`. |
| `workspace_not_found` (`404`) | No workspace has the slug in `iss`. |
| `jwt_signature` | Signed with a different secret. |
| `jwt_expired` | `exp` has passed. Mint a fresh token; the widget asks for one through `crumb.onTokenExpired`. |
| `jwt_ttl` | Lifetime longer than 7 days. |
| `jwt_iat` | `iat` is in the future. |
| `jwt_shape`, `jwt_json` | A required claim is missing, or the payload isn't JSON. |

**Self-host fallback (no token).** A self-hosted install also accepts identity sent in the clear, which is handy for demos and trusted internal tools but lets anyone claim any email. Send `workspace` and `email` as query parameters on `GET` requests, and `workspace_slug` and `account_user_email` in request bodies (form fields for uploads). `POST /api/v1/items` and `POST /api/v1/usage-events` also take `account_name` and `account_user_name`, used to create the person on first contact. Errors: `400 missing_workspace_slug`, `400 missing_email`, `404 workspace_not_found`, `404 user_not_found` (unknown email and no `account_name` to create it with). Cloud refuses this path with `401 jwt_required`.

### Workspace API keys

An API key lets an AI assistant or a script work in your workspace, over [MCP](#mcp-server) or [REST](#rest-api-v2).

- Admins create them under **Settings → API keys**. A workspace can hold 20 active keys.
- The full key (`crumb_sk_…`) is shown once, with a Copy button. Crumb stores only a SHA-256 hash.
- A key acts as the teammate who created it, with that person's **current** role. A viewer's key can read and post internal notes. Status changes and replies made with the key are attributed to its creator. Demoting the creator narrows the key at once.
- Revoking a key takes effect on the next request. Removing the creator from the team deletes their keys, and the remove dialog lists them first.
- Each key has scopes, picked when it is made: **Read only** (`read`), **Read and write** (`read`, `write`), **Read, write and security log** (adds `admin`) or **Full admin** (adds `admin` and `settings`). `settings` lets the key change settings, connections, team and privacy over MCP, and delete requests. Keys made before scopes existed have `read` and `write`, and an older Full admin key doesn't have `settings`. A scope never gives more than the creator's role allows, and a custom role that hides ARR also hides it from the key.
- Keys work on the [REST API v2](#rest-api-v2), `/api/mcp`, [`POST /api/v1/accounts/attributes`](#post-apiv1accountsattributes), [`POST /api/v1/signals`](#post-apiv1signals), [`POST /api/v1/contacts/language`](#post-apiv1contactslanguage) (all `write`) and [`GET /api/v1/audit-events`](#get-apiv1audit-events) (`admin`). The customer API does not accept them.

```
Authorization: Bearer crumb_sk_…
```

---

## Conventions

**Format.** Requests and responses are JSON (`Content-Type: application/json`) except file uploads, which are `multipart/form-data`. Timestamps are ISO 8601 in UTC. Responses can gain new fields over time, so ignore fields you don't recognize.

**Errors.** A failed call answers with an HTTP status and a stable, snake_case code:

```json
{ "error": "item_not_found" }
```

Codes are for your code, not for people: map them to your own words before showing them. Request-body validation answers `400` with the first failing field's code (`missing_title`, `title_too_long`, and so on). A field sent with the wrong JSON type gets a `400` with a validation message instead of a code.

**Rate limits.** The endpoints in the table below have a token bucket per source IP, and some add a looser bucket per workspace once the caller is identified. A bucket holds a burst of `capacity` requests and refills at `refill` per second. An empty bucket answers:

```
HTTP/1.1 429 Too Many Requests
Retry-After: 4

{ "error": "rate_limited", "retry_after_seconds": 4 }
```

Buckets live in the app's memory (shared through Redis when `CRUMB_REDIS_URL` is set). Endpoints marked "default" use `CRUMB_RATE_LIMIT_CAPACITY` (60) and `CRUMB_RATE_LIMIT_REFILL_PER_SEC` (1); the others are fixed.

| Endpoint | Per IP (capacity / refill per s) | Per workspace |
| --- | --- | --- |
| `POST /api/v1/items` | default | 600 / 10 |
| `POST /api/v1/items/{shortId}` | default | 600 / 10 |
| `POST /api/v1/items/{shortId}/close` | default | 600 / 10 |
| `POST /api/v1/reactions` | default | 600 / 10 |
| `POST /api/v1/uploads` | 20 / 0.33 | |
| `POST /api/v1/voice-drafts` | 20 / 0.2, and 6 per person, then 1 a minute | |
| `POST`, `DELETE /api/v1/devices` | 60 / 1 | |
| `GET`, `POST /api/v1/roadmap` | 120 / 2 | |
| `GET /api/v1/changelog` | 120 / 2 | |
| `POST /api/v1/notifications` | 60 / 1 | |
| `PATCH`, `DELETE /api/v1/members` | 60 / 1 | |
| `/api/v1/account/integrations/webhook` | default | |
| `POST /api/v1/usage-events` | default | 1200 / 40, plus a monthly cap on Cloud |
| `POST /api/v1/replay-sessions/{token}/chunks` | 120 / 2 | 600 / 20 |
| `POST /api/v1/captures` | 60 / 1 | |
| `POST /api/v1/inbound/*` | 120 / 2 | |
| `POST /api/mcp`, `/api/v2/*` | 120 / 2 per API key | |
| `POST /api/v1/accounts/attributes` | 10 / 0.2 per API key | |
| `POST /api/v1/signals` | 20 / 1 per API key | |
| `POST /api/v1/contacts/language` | 10 / 0.2 per API key | |
| `GET /api/v1/audit-events` | 60 / 1 per API key | |

`GET /api/v1/me`, `GET /api/v1/items`, `GET /api/v1/items/{shortId}` and `GET /api/v1/uploads/{id}` are not rate limited.

The source IP comes from `CF-Connecting-IP`, then `X-Real-IP`, then the last `X-Forwarded-For` hop. Behind your own proxy, see the README's "Rate limiting" section.

**CORS.** The customer API routes (all but captures and unsubscribe) answer preflights and send `Access-Control-Allow-Origin: *`, allowing `GET, POST, PATCH, DELETE, OPTIONS` with the `Content-Type` and `Authorization` headers, so the widget can call them from your product's origin.

---

## Customer API

Everything here acts for one customer: the person named by the identity token. They see only their own requests and their account's public roadmap and changelog. Auth is the [identity token](#customer-identity-token-customer-api) unless an endpoint says otherwise.

Endpoints:

- [`GET /api/v1/me`](#get-apiv1me): who the caller is, plus workspace settings
- [`GET /api/v1/items`](#get-apiv1items): the caller's requests
- [`POST /api/v1/items`](#post-apiv1items): submit a request
- [`GET /api/v1/items/{shortId}`](#get-apiv1itemsshortid): one request's thread
- [`POST /api/v1/items/{shortId}`](#post-apiv1itemsshortid): reply on a request
- [`POST /api/v1/items/{shortId}/close`](#post-apiv1itemsshortidclose): the customer closes their own request
- [`POST /api/v1/reactions`](#post-apiv1reactions): a one-tap reaction from an app
- [`POST`, `DELETE /api/v1/devices`](#post-apiv1devices): a phone for push notifications
- [`POST /api/v1/uploads`](#post-apiv1uploads), [`GET /api/v1/uploads/{id}`](#get-apiv1uploadsid): attachments
- [`POST /api/v1/voice-drafts`](#post-apiv1voice-drafts): turn a recording into a filled-in request (Cloud)
- [`GET`, `POST /api/v1/roadmap`](#get-apiv1roadmap): public roadmap and following
- [`GET /api/v1/changelog`](#get-apiv1changelog): published changelog
- [`POST /api/v1/notifications`](#post-apiv1notifications): email preferences
- [`PATCH`, `DELETE /api/v1/members`](#patch-apiv1members): account admins manage their teammates
- [`/api/v1/account/integrations/webhook`](#apiv1accountintegrationswebhook): account admins connect their own Slack or Teams channel
- [`POST /api/v1/usage-events`](#post-apiv1usage-events): product usage events (`crumb.track`)
- [`POST /api/v1/replay-sessions/{token}/chunks`](#post-apiv1replay-sessionstokenchunks): session replay (Cloud)
- [`POST /api/v1/captures`](#post-apiv1captures): capture feedback from a browser or email extension
- [`/api/v1/unsubscribe`](#apiv1unsubscribe): unsubscribe links in customer email

Statuses you will see on items:

| Status | Meaning |
| --- | --- |
| `open` | Submitted, not yet looked at. |
| `review` | In review. |
| `planned` | Planned. |
| `progress` | In progress. |
| `shipped` | Shipped. Closes the loop. |
| `declined` | Won't ship. Closes the loop; carries a reason. |
| `deferred` | Set aside for now; carries a reason. |
| `duplicate` | Merged into another item. Closes the loop; carries a reason. |
| `resolved` | The customer closed it themselves. Closes the loop. |

### `GET /api/v1/me`

The caller, their account, and the workspace settings the widget needs. The first call from a real customer also marks the widget as installed in your setup checklist.

Response `200`:

```json
{
  "has_roadmap": true,
  "email_enabled": true,
  "user": { "id": "3f0c…", "name": "Pat Lee", "email": "pat@acme.com", "initials": "PL", "role": "admin" },
  "notifications": { "replies": true, "status": true, "roadmap": true, "unsubscribed_all": false },
  "workspace": {
    "slug": "southbeam",
    "name": "Southbeam",
    "accent": "#E27D3A",
    "launcher_bg": "#1C1815",
    "launcher_edge": "right",
    "launcher_visibility": "auto",
    "launcher_offset_y": 0,
    "session_record_enabled": false,
    "logs_off": false,
    "usage_tracking_enabled": true,
    "voice": true
  },
  "account": { "id": "8a21…", "name": "Acme Co", "member_count": 3 },
  "is_account_admin": true,
  "members": [
    { "id": "3f0c…", "name": "Pat Lee", "email": "pat@acme.com", "initials": "PL", "role": "admin", "item_count": 4 }
  ]
}
```

- `has_roadmap`: the workspace has at least one public roadmap item.
- `workspace.voice`: [`POST /api/v1/voice-drafts`](#post-apiv1voice-drafts) works here. When false, don't offer a record button that fills in the form.
- `email_enabled`: this deployment can send email. When false, notification preferences do nothing.
- `members` is filled only for account admins (empty otherwise). Its ids are what [`/api/v1/members`](#patch-apiv1members) takes.

Errors: the token errors above, `404 account_not_found`.

### `GET /api/v1/items`

The caller's own requests, most recently active first. Not paginated.

Response `200`:

```json
{
  "items": [
    {
      "short_id": "FB-42",
      "title": "CSV export times out on large accounts",
      "body": "Anything over 50k rows fails after a minute.",
      "type": "bug",
      "status": "planned",
      "merged": false,
      "created_at": "2026-01-01T12:00:00.000Z",
      "updated_at": "2026-01-03T09:30:00.000Z",
      "reply_count": 3,
      "last_reply_side": "vendor",
      "turn": "waiting",
      "last_event": { "kind": "reply", "at": "2026-01-03T09:30:00.000Z", "author_name": "Dana Reyes" },
      "vendor_reply_count": 1,
      "last_vendor_reply_at": "2026-01-03T09:30:00.000Z"
    }
  ]
}
```

- `merged` is true when your team merged this request into another. `status` is then that request's status (or `duplicate` once that request's own submitter closed it), and `turn` follows it.
- `reply_count` counts visible messages, including the customer's own (their original text is the first message).
- `last_reply_side`: who moved last. `"vendor"` when your team's latest touch is newer than the customer's latest message (a reply, a status email that was delivered, or setting the request aside), `"customer"` when the customer wrote last, or `null` when neither has happened.
- `turn` is from your team's side: `"yours"` (your team owes the next move), `"waiting"` (your team moved last, per `last_reply_side`) or `"closed"`.
- `last_event` is the latest visible change: `{ "kind": "reply", "at", "author_name" }`, `{ "kind": "status", "at", "status" }`, or `null`.
- `vendor_reply_count` and `last_vendor_reply_at` count only your team's replies, for an unread badge.

### `POST /api/v1/items`

Submit a request as the caller. Sets status `open`.

Request:

```json
{
  "type": "bug",
  "title": "CSV export times out on large accounts",
  "body": "Anything over 50k rows fails after a minute.",
  "attachment_ids": ["5b7e…"],
  "context": {
    "page_url": "https://app.acme.com/reports?tab=export",
    "page_title": "Reports",
    "referrer": "https://app.acme.com/",
    "user_agent": "Mozilla/5.0 …",
    "viewport": { "w": 1440, "h": 900 },
    "locale": "en-US",
    "app_version": "4.2.1"
  },
  "session_token": "<replay session token>"
}
```

| Field | Required | Notes |
| --- | --- | --- |
| `type` | yes | `bug`, `idea` or `question`. Can be left out with `voice: true`. |
| `title` | yes | 1 to 300 characters after trimming. |
| `body` | no | Up to 20,000 characters. Becomes the thread's first message. |
| `attachment_ids` | no | Up to 50 ids from [`POST /api/v1/uploads`](#post-apiv1uploads). Only files the same person uploaded and hasn't attached yet are linked; other ids are ignored. |
| `context` | no | Where the customer was. Best effort: over-long text is cut, malformed fields are dropped, only `http(s)` URLs are kept, and secret-looking query values (`token`, `password`, `code`, `…key` and similar) are replaced with `[redacted]`. Shown to your team on the item. |
| `logs` | no | What the page logged before the customer wrote in, oldest first: up to 500 lines of `{ "t": ISO time, "kind": "console", "network" or "error", "msg": text }`, with `level` for console lines, `status` (0 = no answer) and `ms` for requests, and `n` for repeats. Best effort: bad lines are dropped, `msg` is cut at 1,000 characters, and secret-looking values are redacted. Never kept with health information protection on. |
| `session_token` | no | Cloud: the 32-hex replay session to link. The widget sends it. |
| `client_ref` | no | Your own id for this submission, 8 to 64 of `A-Z a-z 0-9 _ -`. A second POST from the same customer with the same ref returns the first item with `200` and `"duplicate": true`. The mobile SDKs send one so a queued retry never makes a duplicate. |

`context` can also carry `os` ("iOS 26.1", "macOS 15.6"; the widget sends it when the browser gives the real version, which Safari and Firefox don't) and `written_at` (ISO time the customer wrote it). Crumb shows "Written offline, sent 3 hours later" when `written_at` is more than 5 minutes before the item was created.

`voice: true` says the request comes with a voice note: put the audio's upload id in `attachment_ids` (audio files up to 10 MB: m4a, aac, mp3, ogg, webm, wav). There are two ways to send one:

- With a `body`: the customer already checked the words, usually from [`POST /api/v1/voice-drafts`](#post-apiv1voice-drafts). Crumb files the request as sent.
- Without a `body`: send a placeholder `title` such as "Voice note". On Crumb Cloud with AI on, Crumb writes the transcript into the first message, gives the request a title, and picks the type if you left `type` out. Until then, and where AI is off, the type is `idea`.

Workspaces with health information redaction on never send audio to a model. Error: `400 missing_audio`.

Response `201`:

```json
{ "id": "c2d4…", "short_id": "FB-43", "status": "open", "created_at": "2026-01-04T10:00:00.000Z" }
```

Errors: `400 invalid_json`, `invalid_type`, `missing_title`, `title_too_long`, `body_too_long`, `invalid_attachment_id`, `invalid_session_token`, `invalid_client_ref`, `403 submitter_blocked` (your team marked this person's feedback as spam), the token errors, `429 rate_limited`.

### `POST /api/v1/reactions`

A one-tap reaction from an app: thumbs up or down on a screen or feature. Same auth as `POST /api/v1/items`. It shows in Reports, All feedback as an in-app reaction, with the customer's account.

```json
{ "target": "Checkout", "reaction": "down", "comment": "Too many steps", "client_ref": "4b1d…", "context": { "platform": "ios", "app_version": "4.2.1" } }
```

| Field | Required | Notes |
| --- | --- | --- |
| `target` | yes | The screen or feature, 1 to 80 characters. |
| `reaction` | yes | `up` or `down`. |
| `comment` | no | Up to 2,000 characters. Crumb's AI reads it like other comments; a bare tap is not read. |
| `client_ref` | no | As on items: a resend with the same ref returns `200` and `"duplicate": true`. |
| `context` | no | As on items. |

Response `201`: `{ "id": "…" }`. Errors: `400 missing_target`, `target_too_long`, `invalid_reaction`, `comment_too_long`, `403 submitter_blocked`, the token errors, `429 rate_limited`.

### `POST /api/v1/devices`

A phone that gets a push notification when your team replies to one of the caller's requests. The mobile SDKs call it (`registerPush`). Same auth as `POST /api/v1/items`. Needs a Firebase key on Settings, Widget, Mobile apps. The notification shows your workspace's name and the request's title, and carries `crumb_request` (`FB-42`) for your app to open.

```json
{ "token": "fMc1…", "platform": "ios", "locale": "fr" }
```

`token` is the one your app got from Firebase Cloud Messaging. A phone belongs to whoever registered it last. Newest ten phones per person. Response `200`: `{ "ok": true }`. Errors: `400 invalid_token`, `invalid_platform`, the token errors, `429 rate_limited`.

`DELETE /api/v1/devices` with `{ "token": "…" }` stops it. Call it at sign-out.

### `GET /api/v1/items/{shortId}`

One of the caller's requests with its visible thread. Internal notes are never included.

Response `200`:

```json
{
  "item": {
    "short_id": "FB-42",
    "title": "CSV export times out on large accounts",
    "type": "bug",
    "status": "declined",
    "merged": false,
    "created_at": "2026-01-01T12:00:00.000Z",
    "updated_at": "2026-01-03T09:30:00.000Z",
    "status_reason": "Exports over 50k rows move to the scheduled-report flow.",
    "status_changed_at": "2026-01-03T09:30:00.000Z"
  },
  "workspace": { "name": "Southbeam" },
  "messages": [
    {
      "id": "0b6f…",
      "kind": "customer",
      "author_name": "Pat Lee",
      "author_initials": "PL",
      "body": "Anything over 50k rows fails after a minute.",
      "created_at": "2026-01-01T12:00:00.000Z",
      "attachments": [
        {
          "id": "5b7e…",
          "filename": "export.png",
          "content_type": "image/png",
          "size_bytes": 48211,
          "url": "https://crumb.example.com/api/v1/uploads/5b7e…?exp=1767268800&sig=…"
        }
      ]
    }
  ],
  "events": [
    { "id": "e1…", "from_status": null, "to_status": "open", "reason": null, "at": "2026-01-01T12:00:00.000Z", "by_name": null },
    { "id": "e2…", "from_status": "open", "to_status": "declined", "reason": "Exports over 50k rows move to the scheduled-report flow.", "at": "2026-01-03T09:30:00.000Z", "by_name": "Dana Reyes" }
  ]
}
```

- `kind` is `"vendor"` for your team and `"customer"` for anyone on the customer's account.
- `status_reason` and `status_changed_at` belong to the current status (null when it was set without one).
- `merged` is true when your team merged this request into another. `status` is then that request's status (or `duplicate` once that request's own submitter closed it), and `status_reason`, `status_changed_at` and the merge event's `reason` are null.
- `events` always starts with the submission. `by_name` is the teammate who made the change, or null (the submission, and the customer closing it).
- Attachment `url`s are signed links that work for one hour without any other credential.

Errors: `404 item_not_found`, `403 not_your_item` (someone else submitted it), the token errors.

### `POST /api/v1/items/{shortId}`

Reply on one of the caller's requests. Replies from customers are always visible to both sides.

Request:

```json
{ "body": "Still happening on 4.2.1.", "attachment_ids": ["5b7e…"] }
```

Send `body` (up to 20,000 characters), `attachment_ids` (up to 50), or both. Your team is notified.

Response `201`:

```json
{ "id": "7d3a…", "created_at": "2026-01-04T10:05:00.000Z" }
```

Errors: `400 missing_body` (neither text nor attachments), `400 body_too_long`, `404 item_not_found`, `403 not_your_item`, `403 submitter_blocked`, the token errors, `429 rate_limited`.

### `POST /api/v1/items/{shortId}/close`

The caller closes their own request ("I'm all set"), moving it to `resolved`. Repeating the call is harmless.

Request (optional body):

```json
{ "reason": "Found the setting, thanks." }
```

Response `200`:

```json
{ "status": "resolved" }
```

Errors: `409 already_closed` (your team already shipped, declined or merged it), `404 item_not_found`, `403 not_your_item`, `400 reason_too_long`, the token errors, `429 rate_limited`.

### `POST /api/v1/uploads`

Upload one file to attach to a new request or a reply. Send `multipart/form-data` with a single `file` field (on the self-host fallback, add `workspace_slug` and `account_user_email` fields). A signed-in dashboard session also works, for your team's own uploads.

- Up to 10 MB.
- Allowed types: `image/*`, `text/*`, `application/pdf`, `application/json`, `application/zip`, Word and Excel (`application/msword`, `application/vnd.ms-excel`, `application/vnd.openxmlformats-officedocument.*`).
- Attach it by passing the id in `attachment_ids` on the next submit or reply. Files still unattached after an hour are deleted by the [maintenance sweep](#maintenance-jobs).

Response `201`:

```json
{ "id": "5b7e…", "filename": "export.png", "content_type": "image/png", "size_bytes": 48211 }
```

Errors: `400 bad_multipart`, `400 missing_file`, `400 empty_file`, `413 file_too_large`, `415 unsupported_type`, the token errors, `429 rate_limited`.

When the workspace has health information protection on (Enterprise), the response also carries `"phi": "redacted"` (a PNG or JPEG had PHI covered with black boxes, or a text file had it removed) or `"phi": "held"` (a file that can't be read, such as a PDF, is kept for a reviewer and can't be downloaded).

### `POST /api/v1/voice-drafts`

Cloud with AI on. Turns a recording into a filled-in request for the customer to check, change and send. It files nothing, and it doesn't keep the audio.

Send `multipart/form-data` with one `file` field (audio, up to 10 MB; Crumb listens to the first 5 minutes). It answers when the draft is ready, usually in seconds and at most after 85 seconds, so set your client's timeout to 95 seconds.

Response `200`:

```json
{
  "type": "bug",
  "title": "Exported dates use the American format",
  "body": "When I export the invoice list, the dates come out in the American format.\n\nSteps:\n1. Open Reports\n2. Press Export"
}
```

`type` is `bug`, `idea` or `question`, or `null` when Crumb can't tell. The words stay in the language the customer spoke. After the customer checks the draft, upload the audio with [`POST /api/v1/uploads`](#post-apiv1uploads) and send [`POST /api/v1/items`](#post-apiv1items) with `voice: true`, the text and the attachment id.

Errors: `400 missing_file`, `400 empty_file`, `403 submitter_blocked`, `409 voice_unavailable` (check `workspace.voice` first), `413 file_too_large`, `415 unsupported_type`, `422 no_speech`, `429 rate_limited`, `502 voice_failed`. On `409` and `502`, you can still send the recording without a `body`.

### `GET /api/v1/uploads/{id}`

Download an attachment. Any one of these grants access:

- a signed link (`?exp=…&sig=…`, as returned in a thread's attachment `url`) that hasn't expired;
- the identity token of the person who submitted the request, or who uploaded a file not yet attached;
- a dashboard session in the same workspace.

Raster images (PNG, JPEG, GIF, WebP, AVIF, BMP) and PDFs open in the browser; everything else downloads. Responses are `Cache-Control: private, max-age=300`.

Errors: `400 bad_id`, `403 forbidden`, `404 not_found`, `404 bytes_not_found`, `423 held_for_phi_review` (the file is held for a PHI reviewer), `423 quarantined_for_phi_review` (its request was reported for PHI).

### `GET /api/v1/roadmap`

The workspace's public roadmap: the items your team marked public and placed in Now, Next or Later, in board order, then the 10 public items that shipped most recently, newest first. A shipped item is in `shipped` whatever its column.

Response `200`:

```json
{
  "columns": {
    "now": [
      { "id": "1c9e…", "short_id": "IN-7", "name": "Faster exports", "description": "Exports that include every row.", "status": "in_progress", "lane": "now", "shipped_at": null, "following": true }
    ],
    "next": [],
    "later": [],
    "shipped": [
      { "id": "7b2d…", "short_id": "IN-4", "name": "SAML sign-in", "description": null, "status": "shipped", "lane": "shipped", "shipped_at": "2026-01-10T15:00:00.000Z", "following": false }
    ]
  }
}
```

`lane` is the column the entry is in. `shipped_at` is when it shipped, `null` outside `shipped`. `following` says whether the caller follows the item.

### `POST /api/v1/roadmap`

Follow or unfollow a public roadmap item. Followers are emailed when it moves (if their `roadmap` preference is on).

Request:

```json
{ "initiative_id": "1c9e…", "follow": true }
```

Response `200`:

```json
{ "ok": true, "following": true }
```

Errors: `400 invalid_json`, `400 invalid_request` (missing `initiative_id` or a non-boolean `follow`), `404 initiative_not_found` (unknown, not public, or not on the roadmap: a public item that is neither shipped nor in Now, Next or Later), the token errors, `429 rate_limited`.

### `GET /api/v1/changelog`

Published, public changelog entries, newest first.

Response `200`:

```json
{
  "entries": [
    { "id": "4e2b…", "title": "Exports include every row", "body": "Large exports now arrive by email…", "published_at": "2026-01-10T15:00:00.000Z" }
  ]
}
```

### `POST /api/v1/notifications`

Change the caller's email preferences. Send any subset of the booleans.

Request:

```json
{ "replies": true, "status": false, "roadmap": true, "unsubscribed_all": false }
```

`replies`: your team replies. `status`: status changes. `roadmap`: roadmap items they follow or asked for. `unsubscribed_all`: mute every email from this workspace.

Response `200`:

```json
{ "ok": true, "notifications": { "replies": true, "status": false, "roadmap": true, "unsubscribed_all": false } }
```

Errors: `400 invalid_json`, `400 no_fields`, the token errors, `429 rate_limited`.

### `PATCH /api/v1/members`

An account admin changes a teammate's role within their own account. The caller must be an admin of the account (`is_account_admin` in [`/me`](#get-apiv1me)).

Request:

```json
{ "target_user_id": "6a0d…", "role": "member" }
```

Response `200`: `{ "ok": true, "role": "member" }`

Errors: `400 invalid_json`, `400 invalid_request`, `403 not_account_admin`, `404 member_not_found`, `409 last_admin` (the account must keep one admin), the token errors, `429 rate_limited`.

### `DELETE /api/v1/members`

An account admin removes a teammate from their account.

Request:

```json
{ "target_user_id": "6a0d…" }
```

Response `200`: `{ "ok": true, "removed": "6a0d…" }`

Errors: `400 invalid_json`, `400 invalid_request`, `403 not_account_admin`, `404 member_not_found`, `409 cannot_remove_self`, `409 last_admin`, `409 has_items` (people who submitted feedback stay, so their requests keep an author), the token errors, `429 rate_limited`.

### `/api/v1/account/integrations/webhook`

An account admin connects their own Slack or Microsoft Teams incoming webhook, so their team sees your replies, status changes and roadmap updates in their channel as well as by email. Identity token only (no self-host fallback); the caller must be an account admin (`403 forbidden` otherwise).

`GET` answers which channels are connected, never the full URL:

```json
{
  "slack": { "connected": true, "masked_url": "hooks.slack.com/…a1b2" },
  "teams": { "connected": false, "masked_url": null }
}
```

`POST` sets one (an empty or `null` `url` clears it):

```json
{ "provider": "slack", "url": "https://hooks.slack.com/services/T000/B000/XXXX" }
```

URLs must be `https` on `hooks.slack.com`, `*.webhook.office.com` or `*.logic.azure.com` (self-host can lift this with `CRUMB_WEBHOOK_ALLOW_ANY=1`). Answers `{ "ok": true }`.

`DELETE ?provider=slack` (or `teams`) clears one and answers `{ "ok": true }`.

Errors: `400 bad_json`, `400 bad_provider`, `400 invalid_url`, `403 forbidden`, the token errors, `429 rate_limited`.

### `POST /api/v1/usage-events`

Product usage events, what `crumb.track(name, props)` in the widget sends in batches. They feed churn signals and **Reports**. Allowed on self-host; on Cloud it needs a plan with usage analytics, and the workspace's `usage_tracking_enabled` (from [`/me`](#get-apiv1me)) says whether to send.

Request:

```json
{
  "events": [
    { "name": "report_exported", "props": { "rows": 52000 }, "ts": "2026-01-04T10:00:00.000Z", "page_url": "https://app.acme.com/reports" }
  ],
  "session_token": "<replay session token>"
}
```

- 1 to 50 events per call. `name` is 1 to 64 characters.
- `props` is an object. Only its first 30 keys are kept, and props over 4 KB of JSON are stored as `{}`.
- `ts` (ISO 8601 with offset) defaults to the time received. `page_url` is redacted like submission context.

Response `202`: `{ "accepted": 1 }`

Errors: `400 no_events`, `400 too_many_events`, `400 missing_event_name`, `400 event_name_too_long`, `400 invalid_session_token`, `403 usage_analytics_not_entitled`, `429 usage_events_cap_reached` (Cloud monthly cap: 500,000 events on Team, 2,000,000 on Growth), the token errors, `429 rate_limited`.

### `POST /api/v1/replay-sessions/{token}/chunks`

Cloud only (the community build doesn't include it). The widget's session recorder uploads rrweb event chunks here when the workspace has session replay on its plan and switched on; you don't call it yourself. `{token}` is the recorder's 32-hex session token, which is also the credential.

Request: `{ "workspace_slug", "sequence", "started_at", "ended_at", "events": [ … ], "page_url"?, "user_agent"?, "os"?, "viewport_w"?, "viewport_h"?, "screen_w"?, "screen_h"? }`

Response `201`: `{ "session_id": "…", "chunk_id": "…" }`

Errors: `400 invalid_json`, `bad_sequence`, `missing_workspace_slug`, `missing_timing`, `bad_timing`, `missing_events`, `empty_events`, `bad_token`; `403 session_record_not_entitled`, `403 session_record_disabled`, `403 session_token_taken` (another workspace already holds that token); `404 workspace_not_found`; `409 duplicate_sequence`; `410 session_record_cloud_only`; `413 session_too_long`, `session_size_exceeded`, `session_events_exceeded`; `429 replay_monthly_quota_exceeded`, `429 rate_limited`.

### `POST /api/v1/captures`

Capture feedback from a browser or email extension into the pending captures at the top of your Inbox, where your team confirms it onto an account or discards it. It doesn't create an item by itself.

Auth is the workspace's capture address rather than a customer token. With `CRUMB_INBOUND_DOMAIN` and `CRUMB_INBOUND_SECRET` set, **Settings → Widget → Install** shows an address `inbox+<slug>.<token>@<domain>`; send its `<slug>` and `<token>` parts.

Request:

```json
{
  "slug": "southbeam",
  "token": "q8Zr…",
  "from_email": "pat@acme.com",
  "from_name": "Pat Lee",
  "subject": "Exports keep failing",
  "body": "Anything over 50k rows fails after a minute."
}
```

`subject` (up to 300 characters) or `body` (up to 20,000) is required.

Response `200`: `{ "ok": true, "captureId": "a91f…" }`. When the sender was marked as spam the capture is dropped and the answer is still `200`: `{ "ok": true, "accepted": false, "reason": "blocked" }`.

Errors: `400 bad_json`, `400 empty`, `401 unauthorized` (wrong token, or `CRUMB_INBOUND_SECRET` is unset), `404 workspace_not_found`, `429 rate_limited`. Not CORS-enabled: call it from an extension or a server.

### `/api/v1/unsubscribe`

The unsubscribe link in customer emails: `GET /api/v1/unsubscribe?u=<person id>&t=<token>&scope=all|replies|status|roadmap`. `GET` shows a confirmation page and changes nothing (mail scanners open links); the page's button `POST`s back to the same URL. Mail clients' one-click unsubscribe (RFC 8058, `List-Unsubscribe=One-Click`) is honored on `POST`. You only need this to know what the link does.

## Bulk data and the security log

These take a [workspace API key](#workspace-api-keys). They run server to server, without CORS.

### `POST /api/v1/accounts/attributes`

Sets ARR and custom-field values on many accounts at once, for a nightly job from a CRM or a warehouse. Auth: a [workspace API key](#workspace-api-keys) whose creator is an admin or PM. Viewers get `403 forbidden`. Up to 5,000 records and 5 MB per call, 10 calls in a burst per key.

The body is NDJSON (one object per line), a JSON array, or CSV with a header row. Each record names its account by `id` (Crumb's), `crm_id` (the CRM record id a CRM sync stored) or `name` (case-insensitive), tried in that order. `arr` is in dollars (`arr_cents` takes cents). Every other key is an account custom field, by its label (case-insensitive) or its id. A nested `"fields": {…}` object works too.

- A key that is left out keeps its value. An empty value clears it.
- Pick-several values take a list or a `;`- or `,`-separated string.
- A record with a value its field can't hold is skipped whole. The other records still apply.
- Imported ARR counts as entered by hand: a CRM sync does not overwrite it unless the workspace lets the CRM win.

Query: `?dry_run=1` reports what would change and writes nothing. `?create=1` adds an account for a `name` that matches none.

```
curl -X POST https://<your Crumb>/api/v1/accounts/attributes?dry_run=1 \
  -H "Authorization: Bearer crumb_sk_…" \
  -H "Content-Type: application/x-ndjson" \
  --data-binary $'{"crm_id":"001Hs00002","arr":120000,"Segment":"Enterprise"}\n{"name":"Pinedrop","Region":""}'
```

```json
{
  "dry_run": true, "created": 0, "updated": 2, "unchanged": 0, "failed": 0,
  "ignored_keys": [],
  "errors": [],
  "changes": [
    { "line": 1, "account": "Acme Co", "is_new": false,
      "changes": [{ "field": "ARR", "from": "$48,000", "to": "$120,000" }, { "field": "Segment", "from": "Mid-market", "to": "Enterprise" }] }
  ]
}
```

`errors` lists up to 100 `{ line, error }`. `changes` lists up to 50 rows. `ignored_keys` names keys that match no field. Errors: `400 bad_input` (the body can't be read), `401 unauthorized`, `403 forbidden`, `413 too_large`, `429 rate_limited`. The same import is in the app under **Customers → Import data**, with a preview.

### `POST /api/v1/signals`

Adds app reviews, survey answers and other comments to **Reports → All feedback**. They don't become requests. Auth: a [workspace API key](#workspace-api-keys) with the `write` scope whose creator can edit requests. Up to 10,000 records and 20 MB per call.

The body is NDJSON (one object per line), a JSON array, or CSV with a header row. Each record needs `text` (or `body`). These keys are optional: `id`, `date`, `title`, `rating` (1 to 5), `channel` (`beta` or `production`), `lang`, `author`, `url`, `platform`, `app_version`, `os_version`, `device`, `country` and `account` (a customer's name). Any other key is kept with the record.

Sending the same `id` again updates the record. Without an `id`, the text and the date name it, so a repeat adds nothing.

```
curl -X POST https://<your Crumb>/api/v1/signals \
  -H "Authorization: Bearer crumb_sk_…" \
  -H "Content-Type: application/x-ndjson" \
  --data-binary '{"id":"r-1","text":"The export stops at 1,000 rows","rating":2,"date":"2026-12-01"}'
```

Response `200`: `{ "written": 1, "skipped": 0 }`

Errors: `400 bad_input` (with a `message`), `401 unauthorized`, `403 forbidden`, `413 too_large`, `429 rate_limited`.

### `POST /api/v1/contacts/language`

Sets the language that customers get their emails in, for a nightly job. Auth: a [workspace API key](#workspace-api-keys) with the `write` scope whose creator can edit customers. The body is a JSON array of up to 10,000 `{ "email", "language" }` rows. `language` is a code (`fr`), a locale (`fr-CA`) or a name (`Spanish`), and an empty value clears it. Unknown emails are counted and never created. The answer lists the supported `languages`.

Errors: `400 bad_input`, `401 unauthorized`, `403 forbidden`, `413 too_many`, `429 rate_limited`.

### `GET /api/v1/audit-events`

The security log, oldest first, for a SIEM that pulls. Auth: a [workspace API key](#workspace-api-keys) whose creator is an admin. Query: `after_seq` (default 0) and `limit` (1 to 1,000, default 500). Keep the last `seq` you received and pass it back as `after_seq`.

```json
{
  "events": [{
    "id": "5d1c7e2a-…", "seq": 42, "at": "2026-12-20T06:13:00.000Z", "action": "member.role_changed",
    "actor": { "type": "user", "id": "0b6f…", "label": "Lina Ruiz <lina@acme.com>" },
    "target": { "type": "member", "id": "7e2a…", "label": "Sam Lee <sam@acme.com>" },
    "meta": { "from": "viewer", "to": "pm" }, "ip": "203.0.113.7", "user_agent": "Mozilla/5.0 …",
    "prev_hash": "9f2c…", "hash": "4b7e…"
  }],
  "next_after_seq": 42,
  "has_more": false
}
```

Actions: `auth.signed_in`, `auth.signed_out`, `member.invited`, `member.role_changed`, `member.removed`, `api_key.created`, `api_key.revoked`, `webhook.created`, `webhook.updated`, `webhook.deleted`, `field.created`, `field.updated`, `field.deleted`, `accounts.imported`, `integration.connect_started`, `integration.connected`, `integration.connect_failed` (`meta.reason` says why), `data.exported`, `audit.exported`. `actor.type` is `user`, `api_key` or `system`.

Each entry's `hash` is SHA-256 over the previous entry's hash and the entry's own fields, so a changed, missing or reordered entry breaks every hash after it. The database refuses edits and deletes. Entries are kept for at least 6 years. For push delivery, subscribe a webhook to `audit.event`. Errors: `401 unauthorized`, `403 forbidden` (not an admin's key), `429 rate_limited`.

---

## Crumb Line chat (Cloud)

### `/api/v1/line/{slug}`

The web channel of Crumb Line, the assistant end customers talk to instead of a form. The no-login chat page (`/{slug}/talk`) uses it, and so can your own app. No identity token: a conversation is resumed by the `token` the first answer returns. Answers `404` while an admin has Crumb Line off (Settings, Widget, Chat assistant). CORS is open.

- `POST` with `{ "token"?, "text"?, "lang"?, "name"?, "business"? }`. Without a `token` it starts a conversation and returns the assistant's greeting. With `text` it returns the assistant's answer. `lang` is a BCP 47 tag (the browser's language) for the assistant's fixed lines.
- `GET ?token=…` returns the conversation so far, for a page that waits on a teammate's reply.

Both answer `{ "token"?, "status": "assistant" | "person" | "closed", "messages": [{ "id", "from": "you" | "assistant" | "team", "body", "at" }] }`. Rate limited per IP.

The assistant files one request per conversation (`source: "line"`), can add the customer as a follower of a public roadmap entry, and hands the conversation to a person (Waiting on you) when asked, when the customer is upset, or when a message may mean someone is in danger. An email address or mobile number typed in the chat becomes the customer's contact; someone known only by phone gets a placeholder email on the reserved `.invalid` domain, which Crumb never sends to.

Every conversation ends in a request. The chat is a log in that request's Trail, and a teammate answers with the request's normal reply box: public replies on the request show in the chat as `from: "team"`.

To put the chat on a public website, add `<script src="https://<your Crumb host>/talk.js" data-workspace="<slug>" async></script>`. It adds a "Talk to us" button that opens `/{slug}/talk/embed` (the only Crumb Line page any site may frame) in a panel. Optional: `data-label` (button text), `data-color` (hex or `rgb()`), `data-api` (the Crumb origin). `window.crumbTalk.open()` and `.close()` drive it from the page. Settings, Widget, Chat assistant also has a QR code of the chat link to print.

## REST API v2

The main [MCP tools](#tools) as plain HTTP under `/api/v2`. A call runs the matching tool, so the checks, webhooks and emails are the same. The OpenAPI 3.1 spec is at `GET /api/v2/openapi.json` and needs no key.

| Method | Path | Tool | Scope |
| --- | --- | --- | --- |
| GET | `/items` | `list_items` | read |
| GET | `/items/search?q=` | `search_items` | read |
| POST | `/items` | `create_item` | write |
| GET | `/items/{short_id}` | `get_item` | read |
| PATCH | `/items/{short_id}/status` | `update_item_status` | write |
| PATCH | `/items/{short_id}/assignee` | `assign_item` | write |
| POST | `/items/{short_id}/replies` | `reply_to_item` | write |
| GET | `/roadmap` | `list_roadmap` | read |
| GET | `/accounts` | `list_accounts` | read |
| GET | `/salesforce/requests?sf_account_id=` or `?sf_opportunity_id=` | `salesforce_record_requests` | read |
| POST | `/salesforce/feedback` | `salesforce_log_feedback` | write |
| GET | `/outlook/requests` | `outlook_sender_requests` | read |
| POST | `/outlook/feedback` | `outlook_log_feedback` | write |
| GET | `/extension/requests` | `extension_customer_requests` | read |
| POST | `/extension/feedback` | `extension_log_feedback` | write |

GET arguments go in the query string (`q` is the search text). POST and PATCH take a JSON object with the tool's arguments, without `short_id`. Errors are `{"error": "<code>"}` with 400, 401, 403 (`forbidden`, also when the key lacks the scope), 404, 405 or 429. A missing argument is `{"error": "bad_request", "message": "status is required"}`. Each key gets 120 calls in a burst, then 2 a second.

```
curl -H "Authorization: Bearer crumb_sk_…" "https://crumb.example/api/v2/items?status=open&limit=20"
curl -X PATCH -H "Authorization: Bearer crumb_sk_…" -H "content-type: application/json" \
  -d '{"status":"planned"}' https://crumb.example/api/v2/items/FB-42/status
```

---

## OAuth apps

For a third-party app that acts for each person who connects it, instead of one shared key. OAuth 2.0 authorization code with PKCE (RFC 6749, RFC 7636). Metadata: `GET /.well-known/oauth-authorization-server` (RFC 8414).

1. An admin registers the app on **Settings → API keys → OAuth apps** with its redirect URLs (https, or http on localhost). Crumb shows the `client_id` and the secret once.
2. The app sends the person to `GET /oauth/authorize?response_type=code&client_id=…&redirect_uri=…&scope=read%20write&state=…&code_challenge=…&code_challenge_method=S256`. They sign in if needed and choose Allow. Crumb redirects to `redirect_uri?code=…&state=…`. The redirect URL must match a registered one exactly.
3. The app calls `POST /oauth/token` (form-encoded) with `grant_type=authorization_code`, `code`, `redirect_uri`, `client_id` and either `code_verifier` or the secret (HTTP Basic or `client_secret`). A code works once and lives 10 minutes.
4. The answer has `access_token` (1 hour, use it like an API key on the REST API and MCP), `refresh_token` (90 days) and `scope`. `grant_type=refresh_token` gives a new pair, and the old refresh token stops working.
5. `POST /oauth/revoke` with `token` and `client_id` revokes a token (RFC 7009).

Scopes are `read`, `write`, `admin` and `settings`, as for keys. The token acts as the person who allowed it, with their live role. They can disconnect the app on the API keys page. Deleting the app revokes every token it holds.

---

## MCP server

Crumb runs a [Model Context Protocol](https://modelcontextprotocol.io) server so an AI assistant can do what your team does in Crumb: answer requests, plan the roadmap, publish the changelog, read reports and change settings. You sign in, or use a [workspace API key](#workspace-api-keys).

**URL:** `https://<your Crumb origin>/api/mcp`

**Signing in.** Claude and ChatGPT need only the URL. Add it as a custom connector, sign in to Crumb and choose Allow. The app registers itself at `POST /oauth/register` (RFC 7591) and finds the sign-in through `GET /.well-known/oauth-protected-resource` (RFC 9728). It gets the `read`, `write` and `settings` scopes, never `admin`, and acts as you, so it changes only the settings your role can change, and reads the security log only when your role can. Each tool that changes something is marked so, for the assistant to ask you first. What nobody can undo takes two calls: the first shows what would happen and gives a code, and the second needs that code, which stops working when something changed in between. ChatGPT doesn't get `settings` yet, and an app connected before `settings` existed gets it when you connect it again. Only redirect URLs on `claude.ai`, `claude.com`, `chatgpt.com` or http on localhost can register this way. Other apps are [registered by an admin](#oauth-apps). Disconnect it on **Settings → API keys → OAuth apps**.

**Connecting with a key.** **Settings → API keys** shows your exact URL and these snippets. For clients that speak HTTP:

```json
{
  "mcpServers": {
    "crumb": {
      "type": "http",
      "url": "https://crumb.example.com/api/mcp",
      "headers": { "Authorization": "Bearer crumb_sk_…" }
    }
  }
}
```

For clients that only speak stdio, bridge with `mcp-remote`:

```bash
npx mcp-remote https://crumb.example.com/api/mcp --header "Authorization: Bearer crumb_sk_…"
```

### Transport and protocol

- Streamable HTTP, stateless: each `POST` carries one JSON-RPC 2.0 message and gets one JSON response. There is no SSE stream and no session id; `GET` and `DELETE` answer `405`.
- Protocol versions: `2025-06-18` (latest), `2025-03-26` and `2024-11-05`. `initialize` answers with the version the client asked for when it is one of these, and with `2025-06-18` otherwise.
- Methods: `initialize`, `ping`, `tools/list`, `tools/call`. Notifications (such as `notifications/initialized`) get `202 Accepted` with no body.
- JSON-RPC batches (arrays) are refused.

Handshake:

```bash
curl -s https://crumb.example.com/api/mcp \
  -H "Authorization: Bearer $CRUMB_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}'
```

```json
{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"crumb","version":"1.0.0"}}}
```

A tool call:

```json
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list_items","arguments":{"status":"open","limit":20}}}
```

Every tool answers with one text block holding JSON:

```json
{"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"{\n  \"count\": 20,\n  \"items\": [ … ],\n  \"next_cursor\": \"MTc2…\"\n}"}]}}
```

### Errors

| Situation | HTTP | Response |
| --- | --- | --- |
| Missing, unknown or revoked key | `401`, `WWW-Authenticate: Bearer` | JSON-RPC error `-32600`, message `unauthorized` |
| Over the per-key rate limit | `429`, `Retry-After` | JSON-RPC error `-32603`, message `rate_limited` |
| Body isn't JSON | `400` | `-32700` `parse error` |
| A batch | `400` | `-32600` `batch not supported` |
| Unknown method | `200` | `-32601` `method not found: …` |
| Unknown tool | `200` | `-32602` `unknown tool: …` |
| Unexpected server failure | `200` | `-32603` `internal error` |
| The tool ran and failed | `200` | A normal result with `"isError": true` and the reason as its text |

Tool failure reasons. Over MCP, a sentence on what to do follows the code (`not_found: No request with …`):

| Reason | Meaning |
| --- | --- |
| `forbidden` | The role of the key's creator doesn't allow this. A key can do no more than the person who made it. Anyone can still post internal notes. |
| `not_found` | No item with that `short_id` in this workspace. |
| `bad_status` | Not a status your team can set (customers alone set `resolved`). |
| `reason_required` | `declined`, `deferred` and `duplicate` need a `reason`, and so does `planned` when the workspace keeps a decision log. |
| `invalid_cursor` | `cursor` isn't a `next_cursor` this server issued. |
| `assignee_not_found` | No teammate in this workspace has that email. |
| `bad_type` | `type` isn't `bug`, `idea` or `question`. |
| `<argument> is required` | A required argument is missing or empty. |
| A sentence | `create_item` validation, e.g. `Enter a valid email for the submitter.` |

### Pagination

`list_items`, `search_items` and `list_accounts` return at most `limit` rows (200 at most) and a `next_cursor`. When `next_cursor` isn't `null`, call the tool again with the same arguments plus `"cursor": "<next_cursor>"` for the next page. Cursors are opaque and continue strictly after the last row you got, so items created between calls never shift or repeat a page.

### Tools

`tools/list` leaves out the tools made for the Salesforce, Outlook and browser apps, which use the REST API.

Every tool reads and writes only the key's workspace.

| Tool | Kind | What it does |
| --- | --- | --- |
| [`list_items`](#list_items) | read | Items newest first, filterable |
| [`search_items`](#search_items) | read | Substring search over every text field of an item |
| [`get_item`](#get_item) | read | One item with its full thread and timeline |
| [`list_roadmap`](#list_roadmap) | read | Roadmap items by column |
| [`list_accounts`](#list_accounts) | read | Customer accounts by ARR |
| [`update_item_status`](#update_item_status) | write | Change an item's status |
| [`reply_to_item`](#reply_to_item) | write | Reply to the customer, or add an internal note |
| [`create_item`](#create_item) | write | Log feedback for a customer |
| [`assign_item`](#assign_item) | write | Assign or unassign an item |

These do what the Inbox and a request's page do, with the same rules. `tools/list` has the arguments of each. A write tool names every problem before it changes anything.

| Tool | Kind | What it does |
| --- | --- | --- |
| `list_inbox` | read | The Inbox: tabs, sorts, search, filters and columns, with owner, whose turn it is, due time and revenue at stake |
| `get_item_context` | read | What surrounds one request: demand, deals, tickets, fields, evidence, page and device, recording summary, who an email would reach |
| `list_workspace_options` | read | Teammates, teams, tags, roadmap items, custom fields and the filters, columns and sorts `list_inbox` takes |
| `find_duplicates` | read | Requests that ask for the same thing, and who a merge would email |
| `list_untold` | read | Customers who still have to hear the outcome |
| `list_review_queue` | read | Messages, reviews and customer posts that wait to be sorted |
| `list_waiting_on_me` | read | The Waiting on you list |
| `prepare_delete` | read | What a delete or a spam block would take, with the code for `delete_requests`. Deletes nothing |
| `delete_requests` | settings | Deletes requests for good, or marks them as spam. Admins only |
| `update_items` | write | Type, owner, team, fields, reminder and suggestions on up to 50 requests. Emails no customer |
| `update_statuses` | write | One status on up to 50 requests, with who decided |
| `reply_and_close` | write | Reply and mark as shipped or declined, in one email |
| `merge_items`, `unmerge_item` | write | Merge a request into another, and undo it |
| `tell_customers` | write | Email the people who asked, or record who was told by hand |
| `review_capture` | write | Turn a waiting message into a request, dismiss it or bring it back |
| `sort_reviews` | write | Add reviews and posts to a request as evidence, or dismiss them |
| `moderate_post` | write | Approve, reject, hide or lock a customer's post, or ban its author |
| `decide_suggestion` | write | Answer a suggestion of the reviewer |
| `draft_reply`, `translate_item`, `ask_crumb` | write | Crumb's AI, each for one AI action (Cloud) |

These do what the Customers pages and the imports do.

| Tool | Kind | What it does |
| --- | --- | --- |
| `get_customer`, `get_person` | read | Everything a customer's page shows, and one person's details |
| `list_people` | read | Every person with their customer. Needs the right to export |
| `connect_tool` | read | The link where a person connects HubSpot, Stripe and others, and whether it is connected |
| `prepare_customer_delete` | read | What a delete would take, with the code for `delete_customer`. Deletes nothing |
| `delete_customer` | write | Deletes a customer without requests, and its people |
| `import_customers` | write | Up to 200 customers with revenue, custom fields and hierarchy |
| `import_people` | write | Up to 200 people to their customers |
| `import_requests` | write | Up to 100 requests read somewhere else, with their dates and statuses |
| `import_salesforce_ideas` | write | Experience Cloud ideas, through the workspace's Salesforce connection |
| `update_customer`, `update_person` | write | Change or add one customer, change one person |
| `clear_sample_data` | write | Remove the samples a new workspace starts with |

The `import_*` tools only preview until you pass `apply: true`, and email nobody. They can run again safely:

- `import_customers` matches on `crm_id`, then on name. With `crm`, connecting that CRM later finds the same customers.
- `import_requests` needs each request's `id` or `url` in the other tool, and skips the ones it brought in before.
- Revenue from `import_customers` shows as "imported". It never replaces an amount somebody typed or a connected tool set, and a tool connected later takes it over.

These do what the Roadmap, Areas, Changelog and Message many customers pages do.

| Tool | Kind | What it does |
| --- | --- | --- |
| `list_roadmap_items`, `get_roadmap_item` | read | The board and timeline with owner, target, followers, demand and revenue, and everything on one item's page |
| `list_product_map` | read | Themes, areas and sub-areas with demand, revenue and plans, or one area in detail |
| `list_changelog` | read | Drafts and published entries, and who publishing a draft would email |
| `list_mass_messages` | read | Messages to everyone who asked, with how far each one is |
| `prepare_mass_message` | read | Counts who would get a message and gives the code for `send_mass_message`. Sends nothing |
| `send_mass_message` | write | Sends one message to everyone who asked for a request |
| `prepare_changelog_delete` | read | The entry that would go, with the code for `delete_changelog_entry`. Deletes nothing |
| `delete_changelog_entry` | write | Deletes an entry for good |
| `create_roadmap_item`, `update_roadmap_item` | write | Every field of a roadmap item. Emails nobody |
| `move_roadmap_item` | write | Column and order. It moves a public item that has followers only with `email_followers: true` |
| `place_requests` | write | Put up to 50 requests on a roadmap item or in a product area, or answer Crumb's suggestion |
| `update_product_map` | write | Add, rename, move and remove areas, and set owners. Removing an area that holds requests takes a second call with a code |
| `import_product_map` | write | Add a whole map from an outline, a Mermaid mindmap or JSON. Removes nothing, unless `replace` is `true`, which takes a second call with a code |
| `save_changelog_entry` | write | Write or change an entry. Emails nobody |
| `publish_changelog_entry` | write | Publishes an entry. One that emails people or has open requests takes a second call with a code |
| `update_mass_messages` | write | Stop a message that is going out. For admins: the sending speed, and disconnecting Braze or Marketing Cloud |
| `suggest_roadmap_items`, `scan_repo_for_map`, `place_requests_with_ai`, `draft_changelog` | write | Crumb's AI, on Cloud. `suggest_roadmap_items` uses one AI action per request, the others one per call |
| `list_ticket_targets` | read | Which ticket tools are connected, and the teams, projects, repositories or tables of one, with the default |
| `get_fix` | read | A request's code fix: its state, the change, the test and the GitHub links, plus who handles the request and why. A held fix comes with the code for `approve_fix` |
| `approve_fix` | write | Sends a held fix to the public repository. The code is tied to the change that `get_fix` showed |
| `list_deals` | read | The CRM deals linked to a request, the others of the customers who ask for it, and their renewals |
| `create_ticket` | write | Create a ticket in Linear, Jira, GitHub, Azure DevOps or ServiceNow and link it. A second one in the same tool needs `another: true` |
| `link_ticket` | write | Link a ticket that exists by its link or key, or unlink it |
| `draft_ticket` | write | Crumb's AI drafts a ticket, on Cloud, and creates nothing. One AI action |
| `set_ticket_default` | write | Where new tickets go when nobody picks a place. Admins only |
| `link_deal` | write | Link a deal to a request, or unlink it. Changes nothing in the CRM |
| `start_fix` | write | Crumb's AI writes a code fix, on Cloud. Up to 20 AI actions |
| `turn_down_fix` | write | Say no to a fix that waits in Crumb |
| `route_request` | write | Correct who handles a request: `auto_fix`, `product_team` or `teammate` |
| `get_report` | read | The numbers of the Reports pages: pick parts, a range and filters, or a saved report view or dashboard |
| `export_report` | read | The CSV files of Reports: customers, requests or decisions. Needs the right to export data |
| `list_dashboards`, `list_saved_views` | read | Dashboards with their cards and schedule. Saved views of the Inbox, the roadmap and Reports, with the fields a filter can use |
| `get_summary` | read | The AI summary of a customer, roadmap item or product area, and whether it is out of date |
| `save_dashboard`, `delete_dashboard` | write | Dashboards, with who gets them by email or in Slack |
| `save_view`, `delete_view` | write | Saved views, with their filter, sort and Inbox columns, for you, some teammates or everyone |
| `set_reply_target` | write | How fast the team wants to send a first reply |
| `refresh_summary` | write | Crumb's AI writes a new summary, on Cloud. One AI action |
| `list_topics`, `list_feedback`, `compare_releases` | read | Reviews and comments that aren't requests, the topics they sit in, and one app version next to the one before |
| `get_topic_impact`, `get_topic_accuracy` | read | Whether customers who raised a topic left or bought more often, and how often the AI sorts right |
| `add_topic`, `update_topic` | write | The topic tree. Merging or retiring a topic that holds feedback takes a second call with a code |
| `place_feedback` | write | Put feedback in the right topic, or answer the AI's sample |
| `import_outcomes` | write | Load who left or bought. Without `apply: true` it only previews |
| `test_topics` | write | Test the topic AI on feedback you labeled, on Cloud |
| `list_rules`, `try_rules` | read | The rules that place new requests, and what the saved rules or a new one would do with past requests |
| `list_teams` | read | Teams with their reply time, who gets the reminder and how many requests they have |
| `get_auto_fix` | read | Which fixes and suggestions Crumb starts by itself, the limits, the GitHub setup and, with `find`, the repository's files |
| `get_automation_log` | read | What Crumb did by itself or after a yes, with the reason |
| `save_rule`, `delete_rule` | write | Routing rules, their order and whether they are on. While fixes ship without approval, a rule that sends more requests to auto-fix also needs the `settings` scope. Admins only |
| `save_team`, `delete_team` | write | Teams. Deleting one that has requests or rules takes a second call with a code. Admins only |
| `set_auto_fix` | write | The mode, limits and protected files of automatic fixes. Letting fixes ship without approval, or loosening the limits while they do, also needs the `settings` scope |
| `set_automation` | write | The decision log and Crumb's suggestions. Admins only |
| `list_alerts` | read | Alerts on unusual feedback, and the last ones that went out |
| `save_alert`, `delete_alert` | write | Alerts by email, in Slack or through webhooks |
| `get_settings` | read | The workspace's settings by part: look, public pages, ideas portal, chat assistant, fields, products, score, and your own notifications |
| `set_my_notifications` | write | What you get notified about, and how |
| `contact_crumb` | write | Sends a message to Crumb's support in your name |
| `update_workspace` | settings | Name, widget look, customer language, public pages and the emails customers get by themselves |
| `set_custom_domain` | settings | The public pages' own domain, with the DNS records to add |
| `create_roadmap_link`, `revoke_roadmap_link` | settings | Private roadmap links |
| `update_ideas_portal`, `update_chat_assistant` | settings | The public ideas page, and the assistant that talks to customers |
| `save_field`, `delete_field` | settings | Custom fields. Deleting a field or a choice that holds values needs `delete_values`, and says first how many go |
| `save_product`, `delete_product` | settings | Products, which group top areas of the map |
| `set_scoring` | settings | The score that ranks requests |
| `list_connections` | read | Every tool Crumb can connect to, with its state, last sync and problem, plus sources of reviews and webhooks with their last deliveries |
| `get_connection` | read | One connected tool's settings and what they can be set to, read from the tool. Admins only, except for Stripe |
| `list_access` | read | API keys, registered apps and the apps teammates connected. Never the keys themselves |
| `sync_connection` | write | Pulls from a connected tool or a source of reviews now |
| `match_stripe_customer` | write | Links a Stripe customer to a customer, makes one from it, or ignores it |
| `import_reviews` | write | Up to 1,000 app reviews, survey answers or posts. They don't become requests. Admins only |
| `disconnect_tool` | settings | Disconnects a tool. A person signs in or pastes the key again to bring it back |
| `set_crm_revenue_field`, `set_salesforce_sync` | settings | Where revenue comes from, and what goes between Crumb and Salesforce |
| `set_ticket_sync` | settings | What Crumb sends to Linear and Jira, and the Jira site |
| `set_github`, `set_discord`, `set_servicenow_cases` | settings | What each of them brings in |
| `set_cohorts` | settings | The PostHog or Amplitude cohorts requests can be filtered by |
| `set_session_recording` | settings | Whether customers can send a recording of their session |
| `save_review_source`, `remove_review_source` | settings | Sources of app reviews and public posts. One that needs a key returns the page where a person pastes it |
| `update_webhook`, `delete_webhook`, `send_test` | settings | Webhooks. A person makes a new one on its page, which shows the secret |
| `disconnect_app` | write | Disconnects an app you connected yourself |
| `revoke_access` | settings | Revokes an API key, a registered app or a teammate's connection |
| `list_team` | read | People, roles, extra access, access requests and the access review. Without the permission to manage the team: your own access and who can give you more |
| `ask_for_access` | write | Asks for a permission you don't have |
| `invite_teammate` | settings | Invites someone, or sends an invite again. Never returns the link, because it signs in whoever holds it |
| `change_teammate`, `remove_teammate`, `set_extra_access`, `answer_access_request` | settings | One person's role, end date and extra access. Removing needs `remove`, and says first what goes |
| `save_role`, `delete_role` | settings | What each role allows |
| `review_access`, `finish_access_review` | settings | The quarterly access review |
| `get_privacy` | read | AI, redaction, health information, retention and what was deleted lately |
| `update_privacy`, `set_health_protection` | settings | Where AI may read, and what is hidden from text and files |
| `save_retention_rule`, `remove_retention_rule` | settings | Rules that delete old records. One that deletes something right away needs `delete_now`, and says first how many |
| `find_person_data`, `erase_person` | settings | A person's data request. Erasing needs `erase`, and says first how much there is |
| `report_health_information`, `resolve_health_report`, `run_spot_check` | write | Reports and spot checks of health information. Taking words out ends on the request's page |
| `read_security_log` | settings | The security log by page or as a whole, and a check that nothing was changed |
| `get_sign_in` | read | Company sign-in, domains, SCIM tokens and groups, without secrets. Admins only |
| `update_sign_in`, `set_sign_in_domain`, `set_group_role`, `revoke_scim_token` | settings | Company sign-in. A person makes a connection or a token on its page |
| `apply_for_program` | settings | The free program for open source and startups |
| `reply_with_files` | write | A reply with up to 5 files, 7 MB together. `reply_and_close` takes files too |
| `tell_everyone_waiting` | write | Emails everyone who wasn't told that their request shipped. Needs `emails`, the number the first call gives |

Amounts are `null` when the key's creator can't see ARR, and nothing is then sorted or filtered by revenue. ChatGPT sees only the first nine tools while OpenAI reviews the listing.

A write tool needs a role that allows the change (internal notes and `ask_crumb` excepted). They run the same code as the dashboard, so [webhooks](#webhooks), Slack and Teams notifications and customer emails fire exactly as they would there.

#### `list_items`

| Argument | Type | Notes |
| --- | --- | --- |
| `status` | string | One of `open`, `review`, `planned`, `progress`, `shipped`, `declined`, `deferred`, `duplicate`. |
| `type` | string | `bug`, `idea` or `question`. |
| `account` | string | Exact account name. |
| `limit` | integer | Default 50, at most 200. |
| `cursor` | string | `next_cursor` from the previous call. |

```json
{
  "count": 1,
  "items": [
    {
      "short_id": "FB-42",
      "title": "CSV export times out on large accounts",
      "type": "bug",
      "status": "planned",
      "account": "Acme Co",
      "created_at": "2026-01-01T12:00:00.000Z",
      "updated_at": "2026-01-03T09:30:00.000Z"
    }
  ],
  "next_cursor": null
}
```

#### `search_items`

Case-insensitive substring match on any text of an item: title, body, AI summary, translations, linked ticket key and status, page context, account, requester name and email, assignee, roadmap item, tags, reply bodies (internal notes too) and attachment filenames. `%` and `_` match literally. Newest first.

| Argument | Type | Notes |
| --- | --- | --- |
| `query` | string | Required. |
| `limit` | integer | Default 25, at most 200. |
| `cursor` | string | `next_cursor` from the previous call. |

Returns `{ count, items, next_cursor }`, with items shaped like `list_items` minus `updated_at`.

#### `get_item`

| Argument | Type | Notes |
| --- | --- | --- |
| `short_id` | string | Required, e.g. `FB-42`. |

```json
{
  "item": {
    "short_id": "FB-42",
    "title": "CSV export times out on large accounts",
    "body": "Anything over 50k rows fails after a minute.",
    "type": "bug",
    "status": "planned",
    "account": "Acme Co",
    "submitter": "Pat Lee",
    "submitter_email": "pat@acme.com",
    "assignee": "Dana Reyes",
    "created_at": "2026-01-01T12:00:00.000Z",
    "updated_at": "2026-01-03T09:30:00.000Z"
  },
  "replies": [
    { "author": "Pat Lee", "kind": "customer", "internal": false, "body": "Anything over 50k rows fails after a minute.", "created_at": "2026-01-01T12:00:00.000Z" },
    { "author": "Dana Reyes", "kind": "vendor", "internal": true, "body": "Same root cause as FB-17.", "created_at": "2026-01-02T08:00:00.000Z" }
  ],
  "timeline": [
    { "from_status": null, "to_status": "open", "reason": null, "by": null, "at": "2026-01-01T12:00:00.000Z" },
    { "from_status": "open", "to_status": "planned", "reason": null, "by": "Dana Reyes", "at": "2026-01-03T09:30:00.000Z" }
  ]
}
```

`replies` includes internal notes (`internal: true`), which the customer never sees. `assignee` is `null` when unassigned.

#### `list_roadmap`

No arguments. Every roadmap item, grouped as the board shows it: `now`, `next` and `later` in board order, `shipped` newest first whatever its column, and `unscheduled`. `shipped_at` is `null` outside `shipped`.

```json
{
  "now": [{ "short_id": "IN-7", "name": "Faster exports", "description": "Exports that include every row.", "status": "in_progress", "column": "now", "is_public": true, "shipped_at": null }],
  "next": [],
  "later": [],
  "shipped": [{ "short_id": "IN-4", "name": "SAML sign-in", "description": null, "status": "shipped", "column": "later", "is_public": true, "shipped_at": "2026-01-10T15:00:00.000Z" }],
  "unscheduled": []
}
```

#### `list_accounts`

| Argument | Type | Notes |
| --- | --- | --- |
| `limit` | integer | Default 100, at most 200. |
| `cursor` | string | `next_cursor` from the previous call. |

Highest ARR first:

```json
{ "count": 1, "accounts": [{ "name": "Acme Co", "arr_usd": 48000, "since": "2024-03-01T00:00:00.000Z" }], "next_cursor": null }
```

`since` is when the account became a customer, or `null` when unknown.

#### `update_item_status`

| Argument | Type | Notes |
| --- | --- | --- |
| `short_id` | string | Required. |
| `status` | string | Required. `open`, `review`, `planned`, `progress`, `shipped`, `declined`, `deferred` or `duplicate`. |
| `reason` | string | Required for `declined`, `deferred` and `duplicate`. The customer sees it. |

```json
{ "ok": true, "short_id": "FB-42", "status": "planned", "emailed": true, "merged_emailed": 0 }
```

Only `planned`, `progress`, `shipped`, `declined` and `deferred` email the customer, and only when they can be emailed: they wrote in through the widget, have an address, haven't opted out, and the workspace can send email. `emailed` says whether that email actually went out. Customers whose requests were merged into this one get that status email too, on the same terms but without the reason; `merged_emailed` counts them.

#### `reply_to_item`

| Argument | Type | Notes |
| --- | --- | --- |
| `short_id` | string | Required. |
| `body` | string | Required. |
| `internal` | boolean | `true` for a private team note. Default `false`. |

```json
{ "ok": true, "short_id": "FB-42", "reply_id": "7d3a…", "internal": false, "emailed": true }
```

A customer-facing reply emails the customer under the same conditions as status changes; internal notes never do and are never sent to webhooks.

#### `create_item`

| Argument | Type | Notes |
| --- | --- | --- |
| `account` | string | Required. The customer account's name; created if new. |
| `submitter_email` | string | Required. The customer who raised it; created if new. |
| `submitter_name` | string | Defaults to the part of the email before `@`. |
| `type` | string | Required. `bug`, `idea` or `question`. |
| `title` | string | Required. |
| `body` | string | Optional. |

```json
{ "ok": true, "short_id": "FB-44", "account": "Acme Co" }
```

#### `assign_item`

| Argument | Type | Notes |
| --- | --- | --- |
| `short_id` | string | Required. |
| `assignee_email` | string | A teammate's email. Leave it out (or empty) to unassign. |

```json
{ "ok": true, "short_id": "FB-42", "assignee_email": "dana@southbeam.io" }
```

---

## Webhooks

Crumb POSTs a signed JSON event to your endpoints when something happens in your workspace.

**Setup.** Workspace admins add endpoints under **Settings → Webhooks** (up to 10 per workspace):

- The URL must be `http` or `https`. On Cloud its host must resolve, and only to public addresses: private (`10/8`, `172.16/12`, `192.168/16`), loopback, unspecified (`0.0.0.0/8`, `::`), link-local (cloud metadata included), carrier-grade NAT (`100.64/10`), multicast and reserved (`224.0.0.0` and up), and IPv6 unique-local (`fc00::/7`) targets are refused.
- Pick the event types to receive. Every type is ticked to start with, and you can change the selection later. Event types added in later releases aren't ticked on existing endpoints.
- Copy the signing secret when it's shown. Admins can reveal it again or rotate it later.
- **Send test** posts a sample of the endpoint's first subscribed event right away, and each endpoint's delivery log shows its recent attempts with their outcome.

### The request

```
POST /your/endpoint HTTP/1.1
Content-Type: application/json
User-Agent: Crumb-Webhooks/1
X-Crumb-Event: item.status_changed
X-Crumb-Event-Id: 2f9d0c3e-8b1a-4c57-9e6f-1a2b3c4d5e6f
X-Crumb-Signature: sha256=5d41402abc4b2a76b9719d911017c592…

{"id":"2f9d0c3e-8b1a-4c57-9e6f-1a2b3c4d5e6f","type":"item.status_changed","workspace":"southbeam","item":{"short_id":"FB-42","title":"CSV export times out on large accounts","type":"bug"},"from_status":"open","to_status":"planned","reason":null,"at":"2026-01-01T12:00:00.000Z"}
```

| Header | Value |
| --- | --- |
| `X-Crumb-Event` | The event type, the same as the body's `type`. |
| `X-Crumb-Event-Id` | The event's id, the same as the body's `id`. Unique per event; identical across retries and across your endpoints. |
| `X-Crumb-Signature` | `sha256=` and the hex HMAC-SHA256 of the raw request body, keyed by the endpoint's signing secret. |
| `X-Crumb-Test` | `1` on samples sent with **Send test**. Absent on real events. |

Every body has `id`, `type`, `workspace` (your workspace slug) and `at` (when it happened, ISO 8601), plus the fields of its type below.

### Verifying the signature

Recompute the HMAC over the exact bytes you received (before any JSON parsing) and compare in constant time. In Node with Express:

```js
import express from "express";
import { createHmac, timingSafeEqual } from "node:crypto";

const app = express();

app.post("/crumb-webhook", express.raw({ type: "application/json" }), (req, res) => {
  const expected = Buffer.from(
    "sha256=" + createHmac("sha256", process.env.CRUMB_WEBHOOK_SECRET).update(req.body).digest("hex"),
  );
  const got = Buffer.from(req.get("x-crumb-signature") ?? "");
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return res.sendStatus(401);

  const event = JSON.parse(req.body.toString("utf8"));
  // Retries reuse event.id: skip ids you've already handled.
  res.sendStatus(204);
});
```

### Delivery

- **Success** is any `2xx` within 10 seconds. Acknowledge first and do slow work afterwards.
- **Redirects** are not followed and count as failures. Use the final URL.
- **Retries:** a timeout, a connection error, a refused target, `429` or any `5xx` is retried twice with the same id and body: a second attempt about 2 seconds after the first, and a third about 10 seconds after the second. Other responses (`3xx`, other `4xx`) are final.
- **Duplicates and order:** a retry can arrive after you already processed the event, and events can arrive out of order. Deduplicate on the id and use `at` for ordering.
- **No replay:** retries are held by the running app, so a restart drops any that are pending, and spent events aren't resent.
- **Auto-pause:** after 15 failed events in a row the endpoint is paused. Resume it from **Settings → Webhooks** once your receiver is healthy; that resets the count.
- **Internal notes** are never delivered.

### Event types

| Type | Sent when |
| --- | --- |
| [`item.created`](#itemcreated) | An item was created from the widget, the dashboard, Slack, MCP, a message accepted in the Inbox or a connected tool. |
| [`item.status_changed`](#itemstatus_changed) | An item moved to a new status, including when the customer closes it. |
| [`item.reply_created`](#itemreply_created) | Your team or the customer replied on an item. |
| [`item.assigned`](#itemassigned) | An item was assigned or unassigned. |
| [`item.merged`](#itemmerged) | An item was merged into another as a duplicate. |
| [`item.external_status_changed`](#itemexternal_status_changed) | The ticket linked to an item changed status in its tracker. |
| [`ticket.linked`](#ticketlinked) | An item was linked to a tracker ticket. |
| [`ticket.unlinked`](#ticketunlinked) | An item's tracker ticket was unlinked. |
| [`customer.notified`](#customernotified) | The customer was emailed about an item. |
| [`initiative.updated`](#initiativeupdated) | A roadmap item was edited, moved on the roadmap, or made public or private. |
| [`initiative.voted`](#initiativevoted) | A customer voted for a public roadmap item from the widget, or took the vote back. |
| [`initiative.shipped`](#initiativeshipped) | A roadmap item moved to Shipped. |
| [`changelog.published`](#changelogpublished) | A changelog entry was published. |
| [`capture.created`](#capturecreated) | Feedback was captured from email, Slack, the extension or a connector, ready for triage. |
| [`audit.event`](#auditevent) | A new security log entry: a sign-in, a role change, an API key, an export and the like. Point a SIEM here. |
| [`phi.quarantined`](#phiquarantined) | A teammate reported health information that redaction missed, and the request is quarantined. |
| [`phi.resolved`](#phiresolved) | A reviewer confirmed a PHI report or released it as a false alarm. |
| [`signal.spike`](#signalspike) | An alert fired: more feedback, or more complaints, than usual. |

Many payloads share an item reference, `"item": { "short_id": "FB-42", "title": "…", "type": "bug" }`, and a ticket reference, `"ticket": { "provider": "linear", "id": "ENG-128", "url": "https://…" }` (`provider` is `linear`, `jira`, `github`, `azure_devops` or `servicenow`; `url` can be `null`). The samples below leave out `id`, `workspace` and `at`.

#### `item.created`

```json
{ "type": "item.created", "item": { "short_id": "FB-42", "title": "CSV export times out on large accounts", "type": "bug" }, "account": "Globex" }
```

`account` is the customer account's name. Feedback a connected tool sends that Crumb folds into an existing item as a duplicate doesn't send this event (that item isn't new).

#### `item.status_changed`

```json
{ "type": "item.status_changed", "item": { "short_id": "FB-42", "title": "CSV export times out on large accounts", "type": "bug" }, "from_status": "open", "to_status": "planned", "reason": null }
```

`to_status` is any [status](#customer-api), including `resolved` when the customer closed it. `reason` is set when one was given. `from_status` can be `null`.

#### `item.reply_created`

```json
{ "type": "item.reply_created", "item": { "short_id": "FB-42", "title": "CSV export times out on large accounts", "type": "bug" }, "reply": { "id": "0b6f7a52-4c1e-4f0e-9a51-3d2f1b7e9c11", "internal": false, "author": "Dana Reyes", "is_customer": false } }
```

`is_customer` tells which side wrote it. `internal` is always `false` here, since internal notes aren't delivered.

#### `item.assigned`

```json
{ "type": "item.assigned", "item": { "short_id": "FB-42", "title": "CSV export times out on large accounts", "type": "bug" }, "assignee": { "id": "5d1c2e9a-7b3f-4a8e-b6d4-2f9e8c7a1b30", "name": "Dana Reyes" } }
```

`assignee` is `null` when the item was unassigned.

#### `item.merged`

```json
{ "type": "item.merged", "item": { "short_id": "FB-57", "title": "CSV export times out on large accounts", "type": "bug" }, "into": { "short_id": "FB-42" } }
```

`item` is the duplicate; `into` is the item it now lives under.

#### `item.external_status_changed`

```json
{ "type": "item.external_status_changed", "item": { "short_id": "FB-42", "title": "CSV export times out on large accounts", "type": "bug" }, "ticket": { "provider": "linear", "id": "ENG-128", "url": "https://linear.app/acme/issue/ENG-128" }, "from_status": "In Progress", "to_status": "Done" }
```

The statuses are the tracker's own names. Either can be `null`.

#### `ticket.linked`

```json
{ "type": "ticket.linked", "item": { "short_id": "FB-42", "title": "CSV export times out on large accounts", "type": "bug" }, "ticket": { "provider": "linear", "id": "ENG-128", "url": "https://linear.app/acme/issue/ENG-128" } }
```

#### `ticket.unlinked`

```json
{ "type": "ticket.unlinked", "item": { "short_id": "FB-42", "title": "CSV export times out on large accounts", "type": "bug" }, "ticket": { "provider": "linear", "id": "ENG-128", "url": "https://linear.app/acme/issue/ENG-128" } }
```

`ticket` is the one the item was linked to.

#### `customer.notified`

```json
{ "type": "customer.notified", "item": { "short_id": "FB-42", "title": "CSV export times out on large accounts", "type": "bug" }, "notification": { "kind": "status", "channel": "email", "to_status": "shipped" } }
```

`kind` is `reply` (your team's reply was emailed) or `status` (a status change was, with `to_status`; `null` for replies). `channel` is `email`.

#### `initiative.updated`

```json
{ "type": "initiative.updated", "initiative": { "short_id": "IN-7", "name": "Faster exports", "status": "in_progress", "roadmap_column": "now" }, "changes": ["roadmap_column"] }
```

`initiative` is the state after the edit. `changes` names the fields it touched: `name`, `description`, `internal_notes`, `status`, `color`, `owner`, `tracked_events`, `roadmap_column` or `is_public` (shown on, or taken off, the public roadmap). `roadmap_column` is `now`, `next`, `later` or `null`.

#### `initiative.voted`

```json
{ "type": "initiative.voted", "initiative": { "short_id": "IN-7", "name": "Faster exports" }, "vote": { "voted": true, "email": "sam@globex.com", "account": "Globex", "votes": 12 } }
```

A vote is a customer following a public roadmap item from the widget. `voted` is `false` when they take it back. `votes` is the count after the change. Following twice sends nothing.

#### `initiative.shipped`

```json
{ "type": "initiative.shipped", "initiative": { "short_id": "IN-7", "name": "Faster exports", "roadmap_column": "now" }, "requests": 9, "accounts": 6 }
```

It fires once when a roadmap item moves to Shipped, not on later saves. `requests` counts the requests linked to it (merged duplicates left out), and `accounts` the accounts behind them.

#### `changelog.published`

```json
{ "type": "changelog.published", "entry": { "id": "3c9e1a47-6b2d-4f80-9e15-7a4d2c8b0f63", "title": "Exports are 10x faster", "is_public": true }, "initiative": { "short_id": "IN-7", "name": "Faster exports" } }
```

`initiative` is `null` for an entry that announces no roadmap item.

#### `capture.created`

```json
{ "type": "capture.created", "capture": { "id": "9a3e5c71-2b84-4d6f-8e10-6c4b2a9d7f58", "source": "email", "subject": "Exports keep failing", "status": "pending" } }
```

`source` says where it came from: `email`, `slack`, `extension`, or a connector (`gong`, `intercom`, `freshdesk`, `freshchat`, `pendo`, `qualtrics`). It fires only for captures waiting for review, so `status` is always `pending`; ones Crumb accepts or dismisses by itself don't send it.

#### `audit.event`

```json
{ "type": "audit.event", "audit": { "seq": 42, "action": "member.role_changed", "actor": { "type": "user", "label": "Lina Ruiz <lina@acme.com>" }, "target": { "type": "member", "label": "Sam Lee" }, "meta": { "from": "viewer", "to": "pm" }, "hash": "4b7e…" } }
```

`audit` is one security log entry, in the same shape as [`GET /api/v1/audit-events`](#get-apiv1audit-events) returns. Delivery is retried twice. If your receiver misses entries, fill the gap from that endpoint with `after_seq`.

#### `phi.quarantined`

```json
{ "type": "phi.quarantined", "item": { "short_id": "FB-128" }, "incident": { "id": "9c2e4b1a-…", "reported_by": "Lina Ruiz" } }
```

Enterprise, with health information protection on. The payload never carries the request's text or the reporter's note. Use it to open an incident record in your own system.

#### `phi.resolved`

```json
{ "type": "phi.resolved", "item": { "short_id": "FB-128" }, "incident": { "id": "9c2e4b1a-…", "outcome": "confirmed", "removed": 2 } }
```

`outcome` is `confirmed` (the missed terms were removed) or `released` (a false alarm, the text came back as it was). `removed` counts what was taken out.

#### `signal.spike`

```json
{ "type": "signal.spike", "alert": { "id": "3f8a1c2e-…", "rule": "Login problems", "metric": "volume", "topic": "Login crashes", "window_start": "2026-12-01T09:00:00.000Z", "window_end": "2026-12-01T10:00:00.000Z", "observed": 42, "expected": 3.1, "url": "https://…/signals/alerts" } }
```

Sent when an alert rule in **Automation > Alerts** has webhooks on. `metric` is `volume` (more signals than usual) or `negative` (more negative ones). `topic` is `null` when the rule watches its slice as a whole. `expected` is the count the last 28 days predict for the window. The payload never carries signal text.

---

## Privacy (data subject requests)

Find, export or erase everything a workspace holds about one end user, by email (the widget identity's `sub`). Authenticate with a workspace API key (`Authorization: Bearer crumb_sk_…`) whose owner is a workspace admin. Server to server only: no CORS.

| Method | Path | Returns |
|---|---|---|
| `GET` | `/api/v1/privacy/subject?email=jo@acme.com` | Counts: `people`, `requests`, `messages`, `files`, `captures`, `replays`, `usageEvents`, `follows`, `signals` (signals whose author is the email), `outcomes` (churn and conversion records), and `found` |
| `GET` | `/api/v1/privacy/subject?email=jo@acme.com&export=1` | Every record as JSON (files and recordings listed by name and size) |
| `DELETE` | `/api/v1/privacy/subject?email=jo@acme.com` | `{ "deleted": { …counts }, "backup_window_days": 30 }` |

`DELETE` removes the person, the requests they filed (with messages, files and recordings), their messages elsewhere, captured emails and connector records from their address, session replays, usage events, follows, signals whose author is their email (signals mirrored from their requests go with the requests) and churn or conversion records uploaded for them. Their company account stays. The deletion log (Settings > Privacy and AI) records the counts and a SHA-256 of the email, never the email. Backups keep deleted rows until they roll off (`backup_window_days`, from `CRUMB_BACKUP_RETENTION_DAYS`).

Errors: `401 unauthorized`, `403 admin_only`, `400 invalid_email`, `429` with `Retry-After`.

## SSO and SCIM (Enterprise)

Set up in **Settings → Sign-in (SSO, SCIM)**. On Crumb Cloud they come with an Enterprise contract. Self-hosted, set `CRUMB_LICENSE_KEY` to your Enterprise key. Crumb supports SAML 2.0 and OpenID Connect sign-in, and SCIM 2.0 provisioning.

- **SAML**: give your IdP the ACS URL `/api/v1/sso/<workspace>/saml/acs` and the entity ID `/api/v1/sso/<workspace>/saml/metadata`. Assertions must be signed. Crumb rejects a replayed assertion.
- **OIDC**: the redirect URI is `/api/v1/sso/<workspace>/oidc/callback`. Crumb uses PKCE and checks `email_verified`.
- **Domains**: an IdP may sign in only addresses on a domain the workspace verified with a DNS TXT record `crumb-verify=<token>`.
- **Require SSO**: teammates must use the IdP. Admins can still use an email link.
- **SCIM**: base URL `/api/scim/v2`, bearer token from the settings page. Supports `Users` (GET with `eq` filters on `userName`, `externalId`, `emails.value`; POST; PUT; PATCH; DELETE) and `Groups` (GET, POST, PUT, PATCH, DELETE), plus `ServiceProviderConfig`, `ResourceTypes` and `Schemas`. DELETE or `active: false` turns a teammate off: their sessions end and their API keys stop working. SCIM can't turn off the last owner. Groups are stored with their members. In Settings, map a group to a role (Admin, PM, Support, Viewer or a custom role): members get the strongest role of their mapped groups. A group never changes an owner, or someone whose role was set in Crumb.

## Operator endpoints

For whoever runs the Crumb install. None of these take a customer token or an API key.

### Inbound email

Point your mail provider's inbound webhook (Resend Inbound, SendGrid Inbound Parse, Postmark, Mailgun routes) at these, with `CRUMB_INBOUND_DOMAIN` and `CRUMB_INBOUND_SECRET` set. When `CRUMB_INBOUND_SECRET` is set, both require:

```
Authorization: Bearer <CRUMB_INBOUND_SECRET>
```

Both take the same JSON shape: `{ "to": string | string[], "from": string, "text": string, "subject"?: string, "html"?: string, "message_id"?: string, "attachments"?: [{ "filename": string, "content_type": string, "content": string, "content_id"?: string }] }` (`messageId` works too). Quoted earlier messages are stripped from `text`, and bodies are cut to 20,000 characters. Rate limit 120 / 2 per IP.

`content` is the file in base64. Postmark's `Name`, `ContentType`, `Content` and `ContentID` work as they are. If your provider sends only a list of files without their content (Resend does), fetch each file from the provider's API first and add it here. Files follow the rules of [`POST /api/v1/uploads`](#post-apiv1uploads): the same types, 10 MB each, and at most 20 at once from one sender. With health information protection on, they are scanned, redacted or held in the same way. A file that breaks a rule isn't kept, and the message ends with a line that names it and says why. Inline images under 5 KB (signature logos) are dropped. A message can be only files, with no `text`.

Always send `message_id`, the email's `Message-ID`: it's how a provider's retry is recognized. A retry of a message that already landed changes nothing and answers `reason: "duplicate"` (below). Without it, a retry posts or captures the message a second time.

A `200` with `"accepted": false` is final, never an error, so the provider doesn't retry it.

**`POST /api/v1/inbound/reply`** turns a customer's emailed reply into a reply on the thread. `to` must contain the signed reply address (`reply+<shortId>.<token>@<domain>`) that every notification email uses as Reply-To.

- `200 { "ok": true, "accepted": true, "shortId": "FB-42" }`: posted on the thread. The sender is a person on that item's customer account.
- `200 { "ok": true, "accepted": false, "reason": … }`, where `reason` is one of:
  - `unknown_sender`: the sender isn't on the item's account (a colleague not added yet, a personal address, an auto-responder). The reply waits in your Inbox as a pending capture naming the thread it answered, and the response carries its `captureId`.
  - `item_deleted`: the item was deleted (or marked as spam) after the email went out.
  - `blocked`: the sender's feedback was marked as spam. Nothing is posted or captured.
  - `duplicate`: a retry of a `message_id` that already landed.
- Errors: `400 bad_json`, `no_reply_address`, `no_sender`, `empty_body`, `empty_after_quote_strip`; `401 unauthorized`; `403 invalid_token` (items with that FB number exist, but no workspace that holds one signed the address); `404 item_not_found` (no workspace has an item with that FB number, and none that deleted one signed the address).

**`POST /api/v1/inbound/email`** turns mail sent or forwarded to the capture address (`inbox+<slug>.<token>@<domain>`, shown on **Settings → Widget → Install**) into a pending capture.

- `200 { "ok": true, "captureId": "a91f…" }`
- `200 { "ok": true, "accepted": false, "reason": … }`, where `reason` is one of:
  - `blocked`: the sender (for a forward, the customer it came from) had their feedback marked as spam. Nothing is captured.
  - `duplicate`: a retry of a `message_id` that already landed.
- Errors: `400 bad_json`, `no_inbox_address`, `empty`; `401 unauthorized`; `403 invalid_token`; `404 workspace_not_found`.

### Maintenance jobs

Call these from your scheduler with the shared secret:

```
POST /api/v1/internal/<job>
X-Crumb-Sweep-Secret: <CRUMB_INTERNAL_SWEEP_SECRET>
```

| Job | Does | Suggested cadence |
| --- | --- | --- |
| `replay-sweep` | Prunes unlinked replay sessions, expired replays, unattached uploads, aged usage events and public-page follows left unconfirmed (or unsubscribed) once their 7-day confirmation link lapses, and renews Jira status webhooks on Cloud. With `CRUMB_DEMO_WORKSPACE` set, it also moves the demo's dates to today once a day. Optional body `{ "graceMs": 86400000, "limit": 500 }`. | Hourly |
| `crm-sync` | Refreshes accounts and ARR from connected HubSpot or Salesforce. For Salesforce it also syncs contacts, opportunities, renewals and parent accounts, and writes request status back. | Hourly |
| `feedback-sync` | Pulls new conversations from connected feedback sources. | Every 20 minutes |
| `digest` | Emails each teammate's daily or weekly digest (at most one per period), then embeds items AI-entitled workspaces still lack on Cloud. | Daily |
| `reply-timers` | Reminders before and after a first answer is due (Automation, Reply times). | Every 15 minutes |
| `dashboards` | Emails or posts the dashboards whose schedule has come up. | Hourly |
| `notices` | Sends the next batch of each notice to customers, under the workspace's rate. | Every minute |
| `tracker-sync` | Reads linked Azure DevOps and ServiceNow tickets, and moves requests whose ticket changed. | Every 15 minutes |
| `signals` | Copies new requests into All feedback in Reports, and pulls the app review sources that are due. | Every 5 minutes |
| `checkins` | Emails new admins whose workspace went quiet, when `CRUMB_CHECKIN_EMAILS=1`. | Hourly |
| `agent` | The background reviewer. Does nothing on self-host. | Every 10 minutes |

[DEPLOY.md](../DEPLOY.md) has a crontab line for each.

They answer `503 sweep_secret_unset` until the secret is set and `401 unauthorized` for a wrong one.

### Health

- `GET /api/health`: liveness, always `200 { "ok": true }` while the process serves.
- `GET /api/health/ready`: readiness, `200 { "ok": true, "db": "up" }` when Postgres answers, otherwise `503 { "ok": false, "db": "down" }`.

### Provider callbacks

`/api/v1/stripe/webhook` (Cloud billing) and the routes under `/api/integrations/<provider>/` (OAuth callbacks, Slack commands and events, and Linear, Jira and GitHub status webhooks) are called by those providers. The README's integration sections say how to register them.

### Dashboard-internal routes

`/api/v1/feed`, `GET /api/v1/palette` (the ⌘K search), `/api/v1/ask` and the replay viewer's `GET`/`POST` routes under `/api/v1/replay-sessions/{id}/` serve the dashboard itself, need a signed-in dashboard session, and may change without notice. Don't build on them.
