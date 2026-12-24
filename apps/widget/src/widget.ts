// Crumb embed widget — vanilla TS, shadow DOM, no framework.
// Loaded via:
//   <script src="https://your-crumb-host/widget.js"
//           data-workspace="southbeam"
//           data-user-email="maya@acme.co"
//           data-user-name="Maya"
//           data-account-name="Acme Co"
//           defer></script>

import { css } from "./styles"; // minified at build time (build.mjs)
import { captureLogs, clearLogs, recentLogs } from "./logs";
import { canRecord, clock, MAX_SECONDS, startRecording, type Recording, type VoiceNote } from "./voice";
import { en, pickLocale, timeFormat, type Strings } from "./strings";
import { currentOs, readOs } from "./os";
import { redactUrl } from "./redact"; // the recorder's too: page URLs never carry secrets out

// The customer's words, in the widget's language (init() picks it; English
// until then, and in unit tests).
let t: Strings = en;

type ItemType = "bug" | "idea" | "question";

type Status =
  | "open" | "review" | "planned" | "progress"
  | "shipped" | "declined" | "deferred" | "duplicate"
  // Set when the customer closes their own request from this widget.
  | "resolved";

// "auto" and "always" are one behaviour, Shown: the widget has no rule that
// would hide the tab on its own, so both paint it. Both values stay valid
// because workspaces have them saved; only "hidden" changes anything.
type LauncherVisibility = "auto" | "always" | "hidden";

type Config = {
  workspace: string;
  /** Optional identity JWT. When present, sent as Authorization: Bearer
   *  and the API trusts only its claims. Without it, the widget falls back
   *  to data-user-email — fine for the OSS demo, weak for production. */
  jwt?: string;
  userEmail: string;
  userName?: string;
  accountName: string;
  apiBase: string;
  /** Per-embed `data-launcher` override. When set it wins over the
   *  workspace's launcherVisibility — lets one page hide crumb's tab
   *  (e.g. it already runs Intercom) while others keep it. */
  launcherOverride?: LauncherVisibility;
  /** Per-embed `data-offset` (px). Vertical nudge along the docked edge
   *  (positive = down from center) so the tab clears anything the host
   *  renders mid-edge. */
  offsetY?: number;
  /** `data-record-network-bodies="false"`: session record leaves out the
   *  headers, payloads and responses of the page's requests (net.ts). */
  recordNetworkBodies: boolean;
  /** data-record="off": never load the session recorder on this page (the
   *  dashboard's sandboxed preview, where rrweb can't run). */
  recordOff: boolean;
  voiceOff: boolean;
  /** `data-capture-logs="false"` (or the older data-capture-errors): don't
   *  keep the page's recent logs (logs.ts). On unless the host turns it off. */
  captureLogs: boolean;
  /** `data-page-details="false"`: a request carries only the page's origin and
   *  path, not its title, query string, fragment or referrer. */
  pageDetails: boolean;
  /** `data-app-version`: the host app's build, sent with each new request. */
  appVersion?: string;
  /** `data-locale`: the widget's language (BCP 47), ahead of the page's
   *  <html lang> and the browser's. */
  locale?: string;
};

// ─── public JS API ─────────────────────────────────────────
// `window.crumb` is the public surface a host page drives — open the panel
// from their own button or existing chat widget, and record usage events.
// (Distinct from the internal `window.__crumbRecord__` recorder bundle.)
type CrumbApi = {
  /** Open the panel; pass a short id (e.g. "FB-12") to jump to that thread. */
  open: (shortId?: string) => void;
  close: () => void;
  toggle: () => void;
  /** Record a product-usage event for the identified account/user. */
  track: (name: string, props?: Record<string, unknown>) => void;
  /** Fires once the widget has mounted (immediately if already mounted). */
  onReady: (cb: () => void) => void;
  /** Fires with the unread-reply count whenever it changes — lets a host
   *  badge their own launcher when crumb's is hidden. */
  onUnread: (cb: (count: number) => void) => void;
  /** Sign a customer in, or swap in a fresh token, without a page reload.
   *  Reloads their data in place; a different customer replaces the last
   *  one's state entirely. Works before mount (the script can run before
   *  login) and after. */
  identify: (opts: { jwt: string }) => void;
  /** Sign out: forget the customer's data, drafts and unread state, and hide
   *  the launcher until the next identify(). */
  shutdown: () => void;
  /** Fires when the API says the identity token expired, so the host can
   *  mint a new one and call identify(). Once per token. */
  onTokenExpired: (cb: () => void) => void;
  /** Which build of your app the customer is on (same as data-app-version);
   *  sent with each new request. The page and browser are read for you. */
  setContext: (ctx: {
    app_version?: string | null;
    /** "beta" for TestFlight, Play testing tracks and internal builds. */
    channel?: "beta" | "production" | null;
    /** ios | android | web, for apps that wrap the widget in a web view. */
    platform?: "ios" | "android" | "web" | null;
    /** The device model, like "iPhone16,2" or "Pixel 9". */
    device?: string | null;
  }) => void;
  /** Internal: queued calls awaiting mount; drained by init(). */
  q?: Array<[keyof CrumbApi, unknown[]]>;
  /** Internal: guards against a double-injected snippet. */
  __mounted?: boolean;
};

declare global {
  interface Window {
    crumb?: CrumbApi;
  }
}

// Install a queuing stub the moment widget.js executes (the script is
// `defer`, so a host's onclick="crumb.open()" or early crumb.track() must not
// throw before init() runs). init() swaps in the real implementation and
// replays the queue — the same stub-then-hydrate pattern Intercom/Segment use.
function installApiStub(): void {
  if (window.crumb) return; // already a stub, or already mounted
  const q: Array<[keyof CrumbApi, unknown[]]> = [];
  const enqueue = (name: keyof CrumbApi) =>
    ((...args: unknown[]) => { q.push([name, args]); }) as never;
  window.crumb = {
    open: enqueue("open"),
    close: enqueue("close"),
    toggle: enqueue("toggle"),
    track: enqueue("track"),
    onReady: enqueue("onReady"),
    onUnread: enqueue("onUnread"),
    identify: enqueue("identify"),
    shutdown: enqueue("shutdown"),
    onTokenExpired: enqueue("onTokenExpired"),
    setContext: enqueue("setContext"),
    q,
  };
}

type LoopTurn = "yours" | "waiting" | "closed";

// The latest customer-visible event on an item — a reply or a status change.
// Computed server-side so the launcher can phrase loop news ("Maya replied",
// "Shipped: …") without re-deriving loop semantics client-side.
type LastEvent = { kind: "reply" | "status"; at: string; status?: Status; author_name?: string | null };

type FixStep = "writing" | "testing" | "shipping" | "shipped";
const FIX_STEPS: readonly FixStep[] = ["writing", "testing", "shipping", "shipped"];

type ItemSummary = {
  short_id: string;
  title: string;
  // Present so the widget can search across the full description text, not just
  // the title. Optional: older payloads (pre body-in-list) omit it.
  body?: string;
  type: ItemType;
  status: Status;
  created_at: string;
  updated_at: string;
  reply_count: number;
  last_reply_side?: "vendor" | "customer" | null;
  turn?: LoopTurn;
  last_event?: LastEvent | null;
  // List only: replies the vendor wrote (never the customer's own), for unread.
  vendor_reply_count?: number;
  last_vendor_reply_at?: string | null;
  // Thread only: why the current status was set, if the vendor said, and when.
  status_reason?: string | null;
  status_changed_at?: string | null;
  // Merged into another request: `status` is that request's.
  merged?: boolean;
  // Thread only: where an automatic fix is.
  fix_step?: FixStep | null;
  // Thread only, just after sending: a fix may still start by itself.
  fix_pending?: boolean;
};

type ThreadAttachment = {
  id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  /** Short-lived signed link from the thread payload (not on pending uploads). */
  url?: string;
};

type ThreadMessage = {
  id: string;
  kind: "vendor" | "customer";
  author_name: string;
  author_initials: string;
  body: string;
  created_at: string;
  attachments?: ThreadAttachment[];
};

type StatusEvent = {
  id: string;
  from_status: string | null;
  to_status: string;
  reason: string | null;
  at: string;
  by_name: string | null;
};

type ThreadData = {
  item: ItemSummary;
  workspace: { name: string };
  messages: ThreadMessage[];
  events: StatusEvent[];
};

type View =
  | { kind: "list" }
  | { kind: "roadmap" }
  | { kind: "news" }
  | { kind: "settings" }
  | { kind: "setting"; part: SettingPart }
  | { kind: "compose"; type: ItemType; title: string; body: string }
  | { kind: "thread"; shortId: string; reply: string };

// Now, Next and Later, then Recently shipped (the most recent few).
const LANES = ["now", "next", "later", "shipped"] as const;
type Lane = (typeof LANES)[number];
type RoadmapEntry = { id: string; short_id: string; name: string; description: string | null; status: string; following: boolean; lane?: Lane; shipped_at?: string | null };
type RoadmapData = { columns: Partial<Record<Lane, RoadmapEntry[]>> };

// A published changelog entry ("What's new"), newest first from the API.
export type NewsEntry = {
  id: string; title: string; body: string; published_at: string | null;
  version?: string | null; links?: Array<{ label: string; url: string }>;
};

// An entry's version and links. Only http(s) links are shown.
export function newsMetaHtml(e: Pick<NewsEntry, "version" | "links">): string {
  const links = (e.links ?? []).filter(l => /^https?:\/\//i.test(l.url));
  if (!e.version && links.length === 0) return "";
  return `<div class="news-meta">${e.version ? `<span class="news-version">${escapeHtml(e.version)}</span>` : ""}${links
    .map(l => `<a href="${escapeHtml(l.url)}" target="_blank" rel="noopener nofollow">${escapeHtml(l.label)}</a>`).join("")}</div>`;
}

type NotifPrefs = { replies: boolean; status: boolean; roadmap: boolean; unsubscribed_all: boolean };
type Me = {
  user: { id: string; name: string; email: string; initials: string; role: string };
  workspace: { slug: string; name: string; powered_by?: string | null; accent?: string; launcher_bg?: string; launcher_edge?: string; session_record_enabled?: boolean; logs_off?: boolean; voice?: boolean; usage_tracking_enabled?: boolean; launcher_visibility?: LauncherVisibility; launcher_offset_y?: number };
  account: { id: string; name: string; member_count: number };
  is_account_admin: boolean;
  has_roadmap?: boolean;
  // Only true when the deployment can actually send email — gates the
  // Notifications view (no point offering prefs we can't deliver).
  email_enabled?: boolean;
  notifications?: NotifPrefs;
  members: Array<{ id: string; name: string; email: string; initials: string; role: string; item_count: number }>;
};

// `message` is always customer copy (see friendlyError); `code` is the API's
// raw code, kept only to pick the way forward, never shown.
type AsyncState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string; code?: string };

// ─── config ────────────────────────────────────────────────
function readConfig(): Config | null {
  const script = (document.currentScript as HTMLScriptElement | null)
    ?? Array.from(document.scripts).reverse().find(s => s.src.includes("widget.js"))
    ?? null;
  if (!script) return null;
  const d = (k: string) => script.dataset[k] ?? "";

  const workspace = d("workspace");
  const jwt = d("userJwt") || undefined;
  const userEmail = d("userEmail");
  const accountName = d("accountName");
  const missing: string[] = [];
  if (!workspace) missing.push("data-workspace");
  // No identity at all is fine: the script may run before login, and the
  // widget waits for crumb.identify({ jwt }). Half an email identity isn't.
  if (!jwt && userEmail && !accountName) missing.push("data-account-name");
  if (missing.length) {
    console.warn(
      `[crumb] widget did not mount: missing required attribute${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}. ` +
      `See your Crumb dashboard's Settings → Install for the full embed snippet.`,
    );
    return null;
  }

  const explicitApi = d("api");
  const apiBase = explicitApi || new URL(script.src, location.href).origin || location.origin;

  const launcherAttr = d("launcher");
  const launcherOverride =
    launcherAttr === "auto" || launcherAttr === "always" || launcherAttr === "hidden"
      ? (launcherAttr as LauncherVisibility)
      : undefined;
  // data-offset is a single px value: vertical nudge along the docked edge.
  // (Accepts the legacy "x,y" form by reading the y component.)
  const offsetRaw = d("offset");
  let offsetY: number | undefined;
  if (offsetRaw) {
    const parts = offsetRaw.split(",").map(s => parseInt(s.trim(), 10));
    const y = parts.length > 1 ? parts[1] : parts[0];
    if (y != null && Number.isFinite(y)) offsetY = y;
  }

  return {
    workspace,
    jwt,
    userEmail: userEmail || "",
    userName: d("userName") || undefined,
    accountName: accountName || "",
    apiBase,
    launcherOverride,
    offsetY,
    recordNetworkBodies: d("recordNetworkBodies") !== "false",
    recordOff: d("record") === "off",
    voiceOff: d("voice") === "off",
    captureLogs: d("captureLogs") !== "false" && d("captureErrors") !== "false",
    pageDetails: d("pageDetails") !== "false",
    appVersion: d("appVersion") || undefined,
    locale: d("locale") || undefined,
  };
}

// ─── brand mark ────────────────────────────────────────────
// The logo: a speech bubble and its crumb, the small-size drawing of the
// dashboard's `BrandMark`. The launcher and the panel head share it; styles.ts
// colors it (Crumb's own colors until a workspace picks its dot color).
const MARK = `<svg viewBox="0 0 100 100" aria-hidden="true"><path d="M92 47A44 44 0 0 1 35.9 89.8C32 88.7 25 94 17.5 96.2C13.8 97.3 11.3 94.3 12.3 90.8C14 85 13.8 75.4 11.5 72.1A44 44 0 0 1 56.2 4.3A3 3 0 0 1 58.3 8.5A25.5 25.5 0 0 0 88.2 44.1A3 3 0 0 1 92 47Z"/><circle cx="81.3" cy="19.5" r="15.5"/></svg>`;

// ─── icons ─────────────────────────────────────────────────
const ICONS = {
  bug:      `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="5" width="6" height="8" rx="3"/><path d="M3 6l2 1M3 10h2M3 13l2-1M13 6l-2 1M13 10h-2M13 13l-2-1M6 4l1-2h2l1 2"/></svg>`,
  idea:     `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M8 1.5A4.5 4.5 0 0 0 3.5 6c0 2 1 3 2 4v1h5V10c1-1 2-2 2-4A4.5 4.5 0 0 0 8 1.5zM6 13.5h4M6.5 15h3"/></svg>`,
  question: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.5"/><path d="M6 6.5a2 2 0 1 1 3 1.5L8 9.5M8 11.5v.01"/></svg>`,
  chat:     `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14 11.5a1.5 1.5 0 0 1-1.5 1.5H6l-3 2.5V13H3.5A1.5 1.5 0 0 1 2 11.5v-7A1.5 1.5 0 0 1 3.5 3h9A1.5 1.5 0 0 1 14 4.5z"/></svg>`,
  send:     `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2 8l12-6-4 13-3-6z"/></svg>`,
  x:        `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l10 10M13 3L3 13"/></svg>`,
  check:    `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5l3.5 3 7-7"/></svg>`,
  plus:     `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3v10M3 8h10"/></svg>`,
  back:     `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10 4l-4 4 4 4"/></svg>`,
  expand:   `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3h4v4M13 3l-5 5M7 13H3v-4M3 13l5-5"/></svg>`,
  collapse: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13 7H9V3M9 7l4-4M3 9h4v4M7 9l-4 4"/></svg>`,
  attach:   `<svg viewBox="-0.27 -0.39 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13 7L7.5 12.5a3 3 0 0 1-4.24-4.24L9 2.5a2 2 0 0 1 2.83 2.83L6 10.78"/></svg>`,
  mic:      `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="5.75" y="1.75" width="4.5" height="8" rx="2.25"/><path d="M3.25 7.75a4.75 4.75 0 0 0 9.5 0M8 12.5v2"/></svg>`,
  screen:   `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="2.75" width="12.5" height="8.5" rx="1.5"/><path d="M5.5 14h5M8 11.25V14"/></svg>`,
  gear:     `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="2.2"/><path d="M6.81 3.04L7.07 1.47L8.93 1.47L9.19 3.04L10.66 3.65L11.96 2.72L13.28 4.04L12.35 5.34L12.96 6.81L14.53 7.07L14.53 8.93L12.96 9.19L12.35 10.66L13.28 11.96L11.96 13.28L10.66 12.35L9.19 12.96L8.93 14.53L7.07 14.53L6.81 12.96L5.34 12.35L4.04 13.28L2.72 11.96L3.65 10.66L3.04 9.19L1.47 8.93L1.47 7.07L3.04 6.81L3.65 5.34L2.72 4.04L4.04 2.72L5.34 3.65Z"/></svg>`,
  trash:    `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M5 4.5l.5 8h5l.5-8"/></svg>`,
  alert:    `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="8" cy="8" r="6.5"/><path d="M8 4.75v4M8 11.25v.01"/></svg>`,
};

const TYPES: ItemType[] = ["bug", "idea", "question"];

// Statuses worth interrupting the customer for: their loop moved somewhere
// meaningful (committed, in motion, or closed with an outcome). open/review/
// deferred/duplicate are vendor bookkeeping — the launcher stays quiet.
// The menu: what the panel opens on. The rest (a thread, a new request, one
// setting) are details, which slide out beside it on a wide screen.
type Side = "list" | "roadmap" | "news" | "settings";
type SettingPart = "email" | "channels" | "members";
const SIDE_VIEWS = new Set<View["kind"]>(["list", "roadmap", "news", "settings"]);

const NEWS_STATUSES = new Set<Status>(["planned", "progress", "shipped", "declined"]);

// Statuses where the loop is already closed — the customer has nothing left to
// do, so the "close this request" affordance is hidden.
const CLOSED_STATUSES = new Set<Status>(["shipped", "declined", "duplicate", "resolved"]);

// An initiative's status in the customer's words: its request-status twin
// (the dashboard's initiative pill uses the same dots).
const INITIATIVE_STATUS: Record<string, Status> = { open: "open", in_progress: "progress", shipped: "shipped", parked: "deferred" };

// Text and double-quoted attribute values alike: a teammate named
// `x" onfocus="…` must not break out of aria-label="Remove ${name}".
export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// ─── errors, limits, identity (pure; unit-tested) ─────────
// Field caps: LIMITS in apps/dashboard/lib/validation.ts (a unit test pins
// them together), so the box stops taking text before the API would refuse it.
export const MAX_LEN = { title: 300, body: 20_000, reply: 20_000 } as const;

// Customer copy for an API error code, or the HTTP status when the body had
// none. The code itself never reaches the screen.
export function friendlyError(code: string, status = 0): string {
  switch (code) {
    case "jwt_expired":    return t.errExpired;
    case "network":        return t.errOffline;
    case "not_your_item":  return t.errNotYours;
    case "item_not_found": return t.errNotFound;
    // Closing a request the team closed meanwhile (the close endpoint's 409).
    case "already_closed": return t.errClosed;
    case "missing_title":  return t.errNoTitle;
    case "missing_body":   return t.errNoBody;
    case "empty_file":     return t.errEmptyFile;
    // Marked as spam: final, so nothing that invites another try.
    case "submitter_blocked": return t.errBlocked;
  }
  if (code === "rate_limited" || status === 429) return t.errTooMany;
  if (code === "file_too_large" || status === 413) return t.errTooBig;
  if (code === "unsupported_type" || status === 415) return t.errFileType;
  if (/_too_long$/.test(code)) return t.errTooLong;
  if (status === 401 || /^(jwt_|invalid_token|missing_(email|workspace)|user_not_found)/.test(code)) return t.errSignIn;
  return t.errServer;
}

// Cmd/Ctrl+Enter sends; plain Enter is a newline. Never mid-IME: Chinese and
// Japanese input confirm a candidate with Enter (Safari reports that keydown
// as keyCode 229 with isComposing already false).
export function isSendShortcut(e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "isComposing" | "keyCode">): boolean {
  return e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing && e.keyCode !== 229;
}

// The customer a token names (`sub`, their email), read unverified: it only
// keys this tab's drafts and spots a user switch. The API does the verifying.
export function jwtSub(jwt: string): string {
  try {
    const sub = JSON.parse(atob(jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).sub;
    return typeof sub === "string" ? sub : "";
  } catch {
    return "";
  }
}

// Grow a textarea with its text up to its CSS max-height, where it scrolls.
function autoGrow(el: HTMLTextAreaElement): void {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight + 2}px`; // + the 1px borders (border-box)
}

// ─── accessibility (pure; unit-tested) ────────────────────
// The launcher's accessible name: its visible label plus the unread count.
export function launcherLabel(unread: number): string {
  return unread > 0 ? `${t.feedback}, ${t.updates(unread)}` : t.feedback;
}

// Arrow keys move along the tablist (wrapping), Home/End jump to its ends.
// -1: a key the tablist leaves alone.
export function tabStep(key: string, i: number, n: number): number {
  switch (key) {
    case "ArrowRight": return (i + 1) % n;
    case "ArrowLeft":  return (i - 1 + n) % n;
    case "Home":       return 0;
    case "End":        return n - 1;
  }
  return -1;
}

// ─── the customer's loop (pure; unit-tested) ──────────────
// What's new on one request since the customer last looked: a vendor reply
// they haven't opened, or a status move worth interrupting them for. Only the
// vendor's replies count; the customer's own messages are never news.
export function itemNews(it: ItemSummary, seenReplies = 0, seenStatus?: string): { reply: boolean; status: boolean } {
  return {
    reply: (it.vendor_reply_count ?? 0) > seenReplies,
    status: NEWS_STATUSES.has(it.status) && seenStatus !== it.status,
  };
}

// What's new since the customer last looked: a changelog entry published
// after the newest one they had seen. Never looked on this device: all are.
export function newsUnseen(e: NewsEntry, seenAt: string | null): boolean {
  return !seenAt || Date.parse(e.published_at ?? "") > Date.parse(seenAt);
}

// A returning customer's first load since unread moved to its own key (the old
// crumb_seen: map counted every message, theirs too, so it can't say which
// vendor replies they read): every vendor reply so far counts as read, so the
// update lights nothing. Replies from here on are news as usual.
export function seedSeen(list: ItemSummary[]): Record<string, number> {
  const seen: Record<string, number> = {};
  for (const it of list) seen[it.short_id] = it.vendor_reply_count ?? 0;
  return seen;
}

// The launcher's words for it: "Sam replied" / "Shipped: Dark mode". The
// latest event is the vendor's reply only when its time is their last
// reply's; otherwise the customer wrote last and has no name to show.
export function newsPhrase(it: ItemSummary, news: { reply: boolean; status: boolean }): string {
  const e = it.last_event;
  if (news.reply && !(news.status && e?.kind === "status")) {
    return e?.kind === "reply" && e.at === it.last_vendor_reply_at && e.author_name ? t.replied(e.author_name) : t.newReply;
  }
  return t.statusNews(t.statuses[it.status], it.title);
}

// The vendor's reason for where a request stands, shown in plain words atop
// the thread. Not for "open" (a reopen reads "Unmerged") or "resolved" (the
// customer's own close note). A merged request says only that it was combined:
// the reasons it now follows were written to someone else.
export function statusReason(it: ItemSummary): string {
  if (it.merged) return `${t.combined}.`;
  return it.status === "open" || it.status === "resolved" ? "" : it.status_reason?.trim() ?? "";
}

// A signed file link (?exp=, unix seconds) that has expired, or will before a
// new tab can open it. Links without one aren't ours to judge.
export function linkExpired(href: string, now = Date.now()): boolean {
  let exp: string | null = null;
  try { exp = new URL(href).searchParams.get("exp"); } catch { /* not a URL */ }
  return !!exp && /^\d+$/.test(exp) && Number(exp) * 1000 - 30_000 <= now;
}

// The logo's colors on a background. A workspace that kept the stock dot color
// gets Crumb's own two colors; a picked dot color tints the whole mark. The
// Settings > Branding preview has the same rule (BrandingCard.tsx).
const STOCK_DOT = "#2F5BFF";
export function markColors(dot: string, bg: string): { body: string; crumb: string } {
  if (dot.trim().toUpperCase() !== STOCK_DOT) return { body: dot, crumb: dot };
  return inkOn(bg) === "#FFFFFF" ? { body: "#F5753D", crumb: "#DDE8D0" } : { body: "#CF470D", crumb: "#17352A" };
}

// The vendor's accent, when white text on it reads at 4.5:1 (it fills the
// primary button and draws the focus ring); null keeps the panel's own ink.
export function readableAccent(color: string | null | undefined): string | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color?.trim() ?? "");
  if (!m) return null;
  const hex = m[1]!.length === 3 ? m[1]!.replace(/./g, "$&$&") : m[1]!;
  const lum = [0.2126, 0.7152, 0.0722].reduce((sum, w, i) => {
    const v = parseInt(hex.slice(i * 2, i * 2 + 2), 16) / 255;
    return sum + w * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  }, 0);
  return 1.05 / (lum + 0.05) >= 4.5 ? `#${hex}` : null;
}

// Text on a launcher or badge color: white where it reads at 4.5:1, else ink
// (#1C1B22). Anything that isn't a hex color gets white, as the pill had.
export function inkOn(color: string): string {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return "#FFFFFF";
  const hex = m[1]!.length === 3 ? m[1]!.replace(/./g, "$&$&") : m[1]!;
  const lum = [0.2126, 0.7152, 0.0722].reduce((sum, w, i) => {
    const v = parseInt(hex.slice(i * 2, i * 2 + 2), 16) / 255;
    return sum + w * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  }, 0);
  return 1.05 / (lum + 0.05) >= 4.5 ? "#FFFFFF" : "#1C1B22";
}

// A control's identity across a re-render (render() rebuilds the panel's
// markup): its action plus the item, tab, type or setting it acts on, else
// its id (a heading focus was moved to).
function controlKey(el: HTMLElement): string {
  const d = el.dataset;
  return d.act ? [d.act, d.short, d.id, d.tab, d.type, d.key].join("|") : el.id ? `#${el.id}` : "";
}

// ─── fuzzy search ─────────────────────────────────────────
// Tiny dependency-free subsequence matcher: every char of the (lowercased)
// query must appear in order within the text. Score rewards contiguous runs
// and matches at word boundaries (start, after a space/-/_/digit boundary) so
// "rpl strg" still finds "Replay storage" but ranks exact-ish hits higher.
// Returns -1 when the query isn't a subsequence of the text.
function fuzzyScore(query: string, text: string): number {
  if (!query) return 0;
  if (!text) return -1;
  const t = text.toLowerCase();
  let score = 0;
  let ti = 0;
  let run = 0; // length of the current contiguous match streak
  for (let qi = 0; qi < query.length; qi++) {
    const c = query[qi]!;
    const found = t.indexOf(c, ti);
    if (found === -1) return -1;
    // Boundary bonus: matching the first char or one right after a separator.
    const prev = found > 0 ? t[found - 1]! : " ";
    const atBoundary = found === 0 || prev === " " || prev === "-" || prev === "_" || prev === "/";
    run = found === ti ? run + 1 : 1; // contiguous with the previous match?
    score += 1 + run + (atBoundary ? 3 : 0);
    ti = found + 1;
  }
  return score;
}

// Best score across an item's searchable fields, weighted title > id > body.
function scoreItem(query: string, it: ItemSummary): number {
  const title = fuzzyScore(query, it.title);
  const id = fuzzyScore(query, it.short_id);
  const body = fuzzyScore(query, it.body ?? "");
  const best = Math.max(title * 3, id * 2, body);
  // Math.max of all-(-1) fields collapses to a negative — treat as no match.
  return title < 0 && id < 0 && body < 0 ? -1 : best;
}

// Best score across a roadmap entry's name (weighted) and description.
function scoreRoadmap(query: string, e: RoadmapEntry): number {
  const name = fuzzyScore(query, e.name);
  const desc = fuzzyScore(query, e.description ?? "");
  return name < 0 && desc < 0 ? -1 : Math.max(name * 2, desc);
}

// ─── session record bootstrap ─────────────────────────────
// Per-tab session token; sessionStorage so reloads continue, new tabs
// start fresh. 16 random bytes → 32 hex chars → 128 bits of entropy. The
// only realistic exfil vector is XSS on the customer's site, which is
// game-over independently of session record.
const SESSION_TOKEN_KEY = "crumb_replay_token";

function storedSessionToken(): string | null {
  try {
    const t = sessionStorage.getItem(SESSION_TOKEN_KEY);
    return t && /^[0-9a-f]{32}$/.test(t) ? t : null;
  } catch { return null; } // sessionStorage may be blocked
}

function getOrCreateSessionToken(): string {
  const existing = storedSessionToken();
  if (existing) return existing;
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const token = Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  try { sessionStorage.setItem(SESSION_TOKEN_KEY, token); } catch { /* ignore */ }
  return token;
}

// Recording is consent-gated: nothing is sent until the customer explicitly
// opts in (a switch in the compose form). The choice is remembered per tab,
// so a reload mid-session keeps it, and it belongs to that customer: whoever is
// signed in next on this tab starts unasked, with a session of their own.
// "off" is an explicit no, which also keeps the pre-consent buffer off until
// they turn it on again. Same sessionStorage scope as the replay token above.
// A yes covers what the form said then: "on+contents" for the requests'
// headers and contents, a plain "on" for their address, status and timing only.
// Where contents are recorded (`contents`), a plain "on" counts as unasked.
const CONSENT_KEY = "crumb_replay_consent";
function recordChoice(owner: string, contents = false): "on" | "off" | null {
  try {
    const v = sessionStorage.getItem(CONSENT_KEY);
    if (v === `on+contents:${owner}` || (v === `on:${owner}` && !contents)) return "on";
    return v === `off:${owner}` ? "off" : null;
  } catch { return null; }
}
function writeRecordChoice(owner: string, on: boolean, contents: boolean): void {
  try {
    // Withdrawn, or someone else's session on this tab: the next consent
    // starts a fresh one.
    if (!on || !sessionStorage.getItem(CONSENT_KEY)?.endsWith(`:${owner}`)) sessionStorage.removeItem(SESSION_TOKEN_KEY);
    sessionStorage.setItem(CONSENT_KEY, `${on ? (contents ? "on+contents" : "on") : "off"}:${owner}`);
  } catch { /* sessionStorage may be blocked; recording just won't persist */ }
}
function clearRecordChoice(): void {
  try { sessionStorage.removeItem(CONSENT_KEY); sessionStorage.removeItem(SESSION_TOKEN_KEY); } catch { /* ignore */ }
}

// A report just went in linked to this tab's recording (`linked`), so the
// recording stays that report's: the recorder sends it what it still holds and
// stops, and the token goes. Only while it's still the owner's consented
// session. True when it ended it: the caller restarts the recorder, which
// starts the next report's session on that same consent.
export function endLinkedSession(owner: string, linked: string): boolean {
  if (recordChoice(owner) !== "on" || storedSessionToken() !== linked) return false;
  const rec = window.__crumbRecord__;
  try { void rec?.flush?.(); rec?.stop(); } catch { /* ignore */ }
  try { sessionStorage.removeItem(SESSION_TOKEN_KEY); } catch { /* ignore */ }
  return true;
}

// The recorder is its own bundle, loaded once /me says the workspace records.
// `ready` runs when it's there (and again on each later call).
let recorderInjected = false;
function loadRecorder(apiBase: string, ready: () => void) {
  if (window.__crumbRecord__) { ready(); return; }
  if (recorderInjected) return; // still loading: its onload runs `ready`
  recorderInjected = true;
  const s = document.createElement("script");
  s.src = `${apiBase}/widget-record.js`;
  s.async = true;
  s.onload = ready;
  // If the customer's CSP blocks the script, onload won't fire — that's fine,
  // the widget itself keeps working. Document the CSP gotcha in the README.
  document.head.appendChild(s);
}

// ─── main ─────────────────────────────────────────────────
function init(config: Config) {
  // Guard against a snippet injected twice (some tag managers do this) — the
  // first mount owns window.crumb; later calls would double the launcher.
  if (window.crumb?.__mounted) return;

  // The widget's language: data-locale, else the page's, else the browser's.
  const lc = pickLocale([config.locale, document.documentElement.lang, navigator.language]);
  t = lc.t;
  const when = timeFormat(lc.locale);

  // host element
  const host = document.createElement("div");
  host.id = "crumb-widget";
  // `crumb-block` is the opt-out class the recorder bundle reads — keeps
  // the widget out of any session recording it's about to start, so we
  // don't end up with recursive UI playback inside the player.
  host.className = "crumb-block";
  // Screen readers speak the widget in its own language, which can differ
  // from the page around it (an English widget on a German page).
  host.lang = lc.locale;
  host.style.cssText = "position: fixed; inset: auto 0 0 auto; pointer-events: none; z-index: 2147483647;";
  document.body.appendChild(host);

  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = css;
  shadow.appendChild(style);

  // launcher: a "Feedback" pill in a bottom corner, with a round count badge
  // while there's loop news. It reveals immediately using branding cached from
  // a prior visit (or the bottom-right default on first-ever load), then
  // refreshes in place when /me resolves: first paint never waits on it.
  host.setAttribute("data-edge", "right"); // safe default before cache/me apply
  const launcher = document.createElement("button");
  launcher.className = "launcher";
  launcher.dataset.state = "rest";
  // Name: "Feedback" plus the unread count (render() keeps it current).
  launcher.setAttribute("aria-label", launcherLabel(0));
  launcher.setAttribute("aria-expanded", "false");
  launcher.setAttribute("aria-controls", "crumb-panel");
  launcher.style.pointerEvents = "none";
  launcher.style.opacity = "0";
  launcher.innerHTML = `
    <span class="l-mark">${MARK}</span>
    <span class="l-label">${t.feedback}</span>
    <span class="l-count" aria-hidden="true" hidden><span class="l-num"></span></span>`;
  shadow.appendChild(launcher);
  const countEl = launcher.querySelector(".l-count") as HTMLSpanElement;
  const countNumEl = countEl.firstElementChild as HTMLSpanElement;

  // The reply note: pops above the pill once per piece of news (remembered
  // per customer), until they open it, open the panel or dismiss it.
  const peek = document.createElement("div");
  peek.className = "peek";
  peek.innerHTML = `
    <button class="peek-open" data-peek="open"><span class="peek-who"></span><span class="peek-what"></span></button>
    <button class="peek-x" data-peek="dismiss" aria-label="${t.dismiss}">${ICONS.x}</button>`;
  peek.inert = true;
  peek.setAttribute("aria-hidden", "true");
  shadow.appendChild(peek);
  const peekWho = peek.querySelector(".peek-who") as HTMLSpanElement;
  const peekWhat = peek.querySelector(".peek-what") as HTMLSpanElement;
  let peekShown = "";     // the news key shown on this page
  let peekDismissed = ""; // the news key they closed or opened

  // One polite live region for everything worth hearing: sends, errors, loop
  // news. It sits outside the panel, so re-renders don't reset it and it can
  // speak while the panel is closed.
  const live = document.createElement("div");
  live.className = "sr-only";
  live.setAttribute("role", "status");
  live.setAttribute("aria-live", "polite");
  shadow.appendChild(live);
  let liveTimer: ReturnType<typeof setTimeout> | undefined;
  function say(msg: string) {
    live.textContent = "";
    clearTimeout(liveTimer);
    // A beat after clearing, so the same words twice are still read twice.
    liveTimer = setTimeout(() => { live.textContent = msg; }, 100);
  }

  const reducedMotion = (typeof window !== "undefined")
    && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  // Touch screens: never focus a text box the customer didn't tap. The
  // keyboard would pop up over the thread they came to read.
  const coarse = window.matchMedia?.("(pointer: coarse)").matches;

  // Vertical nudge along the edge (workspace setting or per-embed
  // data-offset), composed onto a host CSS var that both the launcher and
  // panel read, so they move together.
  let cfgOffsetY = config.offsetY ?? 0;
  function applyOffsets() {
    // The pill sits in a corner: the nudge raises it (and the panel and note
    // with it) to clear the host's own buttons. Never below the corner.
    host.style.setProperty("--crumb-lift", `${Math.max(0, Math.min(400, cfgOffsetY))}px`);
  }

  // Effective launcher visibility: a per-embed data-launcher override always
  // wins over the workspace setting (so one page can hide the tab while
  // others keep it). Defaults to "auto" (= shown).
  let brandVisibility: LauncherVisibility = "auto";
  // No customer yet (the script ran before login, or after shutdown()):
  // nothing to show until identify().
  function identified(): boolean { return !!(config.jwt || config.userEmail); }
  function launcherHidden(): boolean {
    return !identified() || (config.launcherOverride ?? brandVisibility) === "hidden";
  }
  function applyVisibility() {
    launcher.style.display = launcherHidden() ? "none" : "";
  }

  // Host hooks for the loop-news signal — lets a site that hid crumb's
  // launcher badge their own. Notified from render() when the count changes.
  const unreadListeners: Array<(n: number) => void> = [];
  let lastUnread = -1;
  function notifyUnread(count: number) {
    if (count === lastUnread) return;
    lastUnread = count;
    for (const cb of unreadListeners) { try { cb(count); } catch { /* host cb */ } }
  }

  function applyBranding(opts: {
    dot?: string | null;
    bg?: string | null;
    edge?: string | null;
    visibility?: LauncherVisibility | null;
    offsetY?: number | null;
  }) {
    if (opts.dot) {
      const stock = opts.dot.trim().toUpperCase() === STOCK_DOT;
      launcher.style.setProperty("--crumb-accent", stock ? "#CF470D" : opts.dot);
      // Inside the panel the accent fills the primary button and draws the
      // focus ring, unless white on it would fail 4.5:1 (then the panel's ink).
      const brand = stock ? "#1D5540" : readableAccent(opts.dot);
      panel.classList.toggle("branded", !!brand); // hover darkens it a step
      if (brand) {
        panel.style.setProperty("--c-brand", brand);
        panel.style.setProperty("--c-brand-soft", `${brand}24`); // 14% alpha
      } else {
        panel.style.removeProperty("--c-brand");
        panel.style.removeProperty("--c-brand-soft");
      }
    }
    if (opts.bg) {
      launcher.style.setProperty("--crumb-launcher-bg", opts.bg);
      launcher.style.setProperty("--crumb-launcher-ink", inkOn(opts.bg));
    }
    if (opts.dot) {
      const lb = markColors(opts.dot, opts.bg ?? "#FFFFFF");
      launcher.style.setProperty("--mark-body", lb.body);
      launcher.style.setProperty("--mark-crumb", lb.crumb);
      const pb = markColors(readableAccent(opts.dot) ?? STOCK_DOT, "#FFFFFF");
      panel.style.setProperty("--mark-body", pb.body);
      panel.style.setProperty("--mark-crumb", pb.crumb);
      // The count badge: the dot color, with whichever of white or ink reads on it.
      const count = opts.dot.trim().toUpperCase() === STOCK_DOT ? "#CF470D" : opts.dot;
      launcher.style.setProperty("--crumb-count-bg", count);
      launcher.style.setProperty("--crumb-count-ink", inkOn(count));
    }
    if (opts.edge === "right" || opts.edge === "left") {
      host.setAttribute("data-edge", opts.edge);
    }
    // Offset: only the workspace/cache value flows through here; a per-embed
    // data-offset (config.offsetY) is already baked into cfgOffsetY. Don't
    // let a null/absent server value clobber an explicit per-embed offset.
    if (config.offsetY == null && opts.offsetY != null) cfgOffsetY = opts.offsetY;
    applyOffsets();
    if (opts.visibility) brandVisibility = opts.visibility;
    applyVisibility();
  }

  function settleLauncher(opts: {
    dot?: string | null;
    bg?: string | null;
    edge?: string | null;
    visibility?: LauncherVisibility | null;
    offsetY?: number | null;
  }) {
    applyBranding(opts);

    // Launcher hidden (host drives crumb via window.crumb.open()) — nothing to
    // reveal. The panel still works; we just never paint the tab.
    if (launcherHidden()) return;

    // Reveal with a single quiet fade — the whisper tab doesn't announce
    // itself. (Instant under prefers-reduced-motion.)
    launcher.style.transition = reducedMotion ? "none" : "opacity 200ms cubic-bezier(0.25, 1, 0.5, 1)";
    launcher.style.opacity = "1";
    launcher.style.pointerEvents = "auto";
  }

  // scrim (only visible when expanded). Pointer-events live in CSS — the
  // closed panel/scrim must stay click-through (an inline `auto` here would
  // beat the stylesheet and leave an invisible hit-target over the host page,
  // swallowing the launcher's hover now that both sit mid-edge).
  const scrim = document.createElement("div");
  scrim.className = "scrim";
  shadow.appendChild(scrim);

  // panel: a modal dialog named by its header title (each view's own).
  // render() makes it inert while closed and moves focus in and back out.
  const panel = document.createElement("div");
  panel.className = "panel";
  panel.id = "crumb-panel";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  panel.setAttribute("aria-labelledby", "crumb-title");
  shadow.appendChild(panel);

  // Two panes on a wide screen (desktop), one view at a time below it.
  const wideMQ = window.matchMedia?.("(min-width: 900px)");
  const wideScreen = () => !!wideMQ?.matches;
  // The menu's tabs. A customer with no requests yet gets the form as the
  // first one, where the list will be.
  function tabKeys(): Side[] {
    const s: Side[] = ["list"];
    if (me?.has_roadmap) s.push("roadmap");
    if (news?.length) s.push("news");
    return s;
  }
  const noRequests = () => !!items && !items.length;
  // The form in the list's place (never a detail while there's no list).
  const landing = () => noRequests() && side === "list";
  // A detail is out beside the menu.
  const isTwo = (v: View = view) => wideScreen() && !SIDE_VIEWS.has(v.kind) && !landing();
  // The menu on screen, beside a detail or alone; null while a detail covers it.
  const menuOf = (v: View): Side | null => SIDE_VIEWS.has(v.kind) ? v.kind as Side : isTwo(v) ? side : null;
  wideMQ?.addEventListener?.("change", () => { if (open) { expanded = false; render(); } });
  // Where render functions write: the panel, or one of its two panes.
  let root: HTMLElement = panel;
  let mainPane: HTMLElement | null = null;
  // The menu last shown: beside an open detail, and where Back goes.
  let side: Side = "list";

  // state
  let open = false;
  let expanded = false;
  let leaving: HTMLElement | null = null; // a detail sliding shut
  let items: ItemSummary[] | null = null; // null = not yet loaded
  // Pending attachments for one composer: "compose" or a thread's short id
  // (attachFor). Cleared when another composer opens or on a successful send.
  let pendingAttachments: ThreadAttachment[] = [];
  let attachFor = "";
  let uploadingAttachment = false;
  let attachmentError: string | null = null;
  // A voice note for the compose form. It stays on this device until they
  // send; Crumb hears it once to fill in the form and keeps nothing.
  // `id`: its upload, once sent. `typed`: they chose a type themselves.
  type Listening = { kind: "recording"; rec: Recording | null; tick?: ReturnType<typeof setInterval> };
  type VoiceState = { kind: "idle" } | Listening | { kind: "working" };
  let voice = { kind: "idle" } as VoiceState;
  let voiceNote: (VoiceNote & { id?: string }) | null = null;
  let voiceFilled = false;
  let voiceError: string | null = null;
  let typed = false;
  // The browser can capture a screen, window or tab (desktop, https, and not
  // blocked by the host page's display-capture policy).
  const canCapture = typeof navigator.mediaDevices?.getDisplayMedia === "function"
    && (document as Document & { featurePolicy?: { allowsFeature(f: string): boolean } }).featurePolicy?.allowsFeature("display-capture") !== false;
  // The host app's build: data-app-version, or crumb.setContext().
  let appVersion = config.appVersion ?? "";
  let appChannel = "";
  let appPlatform = "";
  let appDevice = "";
  let listState: AsyncState = { kind: "idle" };
  let view: View = { kind: "list" };
  let thread: ThreadData | null = null;
  let threadState: AsyncState = { kind: "idle" };
  let roadmap: RoadmapData | null = null;
  let roadmapState: AsyncState = { kind: "idle" };
  // One lane of the loaded roadmap (none before it loads).
  const laneOf = (k: Lane): RoadmapEntry[] => roadmap?.columns[k] ?? [];
  // What's new: loaded on the first open; its tab shows once it has entries.
  let news: NewsEntry[] | null = null;
  let newsState: AsyncState = { kind: "idle" };
  // Live fuzzy-search query for the "Your feedback" list. Persists while the
  // panel is open; reset when navigating away from the list (see handlers).
  let searchQuery = "";
  let submitState: AsyncState = { kind: "idle" };
  // Customer-close ("resolve") of the open thread. closeConfirm gates a one-tap
  // confirm so a stray click can't close a request; both reset on thread load.
  let closeState: AsyncState = { kind: "idle" };
  let closeConfirm = false;
  let me: Me | null = null;
  let meState: AsyncState = { kind: "idle" };
  let memberMsg: string | null = null;
  let channelMsg: string | null = null;
  // Webhook URLs typed but not saved yet: a re-render or a refused save keeps them.
  const channelDraft = { slack: "", teams: "" };
  // The account's Slack/Teams channels as the server reports them (masked).
  let channels: Record<"slack" | "teams", { connected: boolean; masked_url: string | null }> | null = null;
  let channelsState: AsyncState = { kind: "idle" };
  // A removal waiting on its inline confirm: a member id, "slack" or "teams".
  let askRemove: string | null = null;
  // A Follow that failed and was rolled back; cleared on the next try or view.
  let followMsg: string | null = null;
  // Identity generation: bumped whenever the customer changes, so a response
  // still in flight for the previous one is dropped (see call()).
  let epoch = 0;
  // crumb_open deep link that arrived before anyone was signed in.
  let pendingOpen: string | null = null;
  // The token the API last reported expired, so onTokenExpired fires once per token.
  let expiredJwt: string | undefined;
  const expiredListeners: Array<() => void> = [];
  // Where the next render() puts focus: true = the view's first sensible
  // control, a selector = that control. False = keep it where it is.
  let moveFocus: boolean | string = false;
  // What had focus when the panel opened (a host button), to return it on close.
  let opener: HTMLElement | null = null;
  let lastSaid = "";  // [data-live] text already announced
  let prevNews = -1;  // unread count at the last render; -1 = list not loaded
  let renderedAt: string[] = []; // what each pane last showed
  let justSent = ""; // the request they sent last: its thread says who replies

  // Every navigation moves focus to the new view; `focus` names a control
  // (a selector) or opts out (false) when the view only changes in place.
  const setView = (v: View, focus: boolean | string = true) => {
    leaveMenu(menuOf(view), menuOf(v));
    // Files belong to the composer they were attached in.
    const box = v.kind === "compose" ? "compose" : v.kind === "thread" ? v.shortId : attachFor;
    if (box !== attachFor) { attachFor = box; pendingAttachments = []; attachmentError = null; dropVoice(); }
    followMsg = null;
    askRemove = null;
    view = v;
    moveFocus = focus;
    render();
  };

  // What was on screen in the menu counts as seen once it goes, and a search
  // is dropped so a return starts clean.
  function leaveMenu(from: Side | null, to: Side | null) {
    if (from === to) return;
    if (from === "list") { markAllStatusesSeen(); searchQuery = ""; }
    if (from === "news") markNewsSeen();
  }

  // A detail is out: swap the menu, and the detail stays.
  function showSide(s: Side) {
    leaveMenu(side, s);
    followMsg = null;
    side = s;
    moveFocus = `[data-tab="${s}"]`;
    render();
  }

  // The form, with any unsent draft.
  function composeView(): Extract<View, { kind: "compose" }> {
    const c = readDrafts().compose;
    return { kind: "compose", type: c?.type ?? "idea", title: c?.title ?? "", body: c?.body ?? "" };
  }

  // Before each render: keep the view one that exists. A setting that went
  // away falls back to the menu, and with no requests the form is the list.
  function settleView() {
    if (view.kind === "setting" && me && !settingParts().includes(view.part)) view = { kind: settingParts().length ? "settings" : "list" };
    if (SIDE_VIEWS.has(view.kind)) side = view.kind as Side;
    if (side !== "settings" && !tabKeys().includes(side)) side = "list";
    if (view.kind === "list" && noRequests()) {
      view = composeView();
      if (attachFor !== "compose") { attachFor = "compose"; pendingAttachments = []; attachmentError = null; dropVoice(); }
    }
    if (menuOf(view) === "roadmap" && roadmap === null && roadmapState.kind === "idle") {
      // After this render, which it would otherwise start again halfway.
      queueMicrotask(() => { if (roadmap === null && roadmapState.kind === "idle") void fetchRoadmap(); });
    }
  }

  // ── branding cache (instant first paint) ──────────────────
  // Persist /me branding so repeat visits paint the launcher with the correct
  // colors/position immediately — no waiting on the /me round-trip.
  type CachedBrand = { accent?: string; launcher_bg?: string; launcher_edge?: string; launcher_visibility?: LauncherVisibility; launcher_offset_y?: number };
  function brandKey(): string { return `crumb_brand:${config.workspace}`; }
  function readCachedBrand(): CachedBrand | null {
    try { return JSON.parse(localStorage.getItem(brandKey()) || "null"); } catch { return null; }
  }
  function writeCachedBrand(b: CachedBrand): void {
    try { localStorage.setItem(brandKey(), JSON.stringify(b)); } catch { /* storage blocked */ }
  }

  // ── unread watermark (vendor → customer reply signal) ──────
  // localStorage map { short_id: vendor replies seen } per workspace+user. An
  // item is "unread" when its vendor_reply_count grew since the customer last
  // opened its thread, so their own messages (the request body, a reply, an
  // email) never light it. Drives the launcher badge and the row dots so a
  // reply is visible on next page load without reopening every thread.
  // Best-effort: blocked storage (incognito) means {} and every vendor reply
  // reads as new. ponytail: per device; a server-side read mark if customers
  // move between devices a lot. (crumb_seen: held total message counts.)
  function seenKey(): string {
    return `crumb_seen_vendor:${config.workspace}:${userKey()}`;
  }
  // Cached so render() (called on every interaction/animation tick) doesn't
  // re-parse localStorage each time. The cache holds the live object; writes
  // mutate it in place.
  let seenCache: Record<string, number> | null = null;
  function getSeen(): Record<string, number> {
    if (seenCache) return seenCache;
    let m: Record<string, number>;
    try { m = JSON.parse(localStorage.getItem(seenKey()) || "{}") || {}; } catch { m = {}; }
    seenCache = m;
    return m;
  }
  // Record the vendor replies seen for a thread. Pass the freshly-loaded
  // thread's count, not the (possibly-unloaded) list's, so deep-link and boot
  // opens clear the badge correctly.
  function markThreadSeen(shortId: string, count: number) {
    const m = getSeen();
    m[shortId] = count;
    try { localStorage.setItem(seenKey(), JSON.stringify(m)); } catch { /* storage blocked — cache still updated */ }
  }

  // ── status watermark (loop-progress signal) ────────────────
  // localStorage map { short_id: status } per workspace+user. An item carries
  // status news when its status moved to a customer-meaningful one (planned/
  // progress/shipped/declined) since the customer last saw it — so a shipped
  // outcome lights the launcher even when no reply was written. Same
  // best-effort storage posture as the reply watermark above.
  function statusSeenKey(): string {
    return `crumb_status_seen:${config.workspace}:${userKey()}`;
  }
  let statusSeenCache: Record<string, string> | null = null;
  function getStatusSeen(): Record<string, string> {
    if (statusSeenCache) return statusSeenCache;
    let m: Record<string, string>;
    try { m = JSON.parse(localStorage.getItem(statusSeenKey()) || "{}") || {}; } catch { m = {}; }
    statusSeenCache = m;
    return m;
  }
  function writeStatusSeen(m: Record<string, string>) {
    try { localStorage.setItem(statusSeenKey(), JSON.stringify(m)); } catch { /* storage blocked — cache still updated */ }
  }
  function markStatusSeen(shortId: string, status: string) {
    const m = getStatusSeen();
    m[shortId] = status;
    writeStatusSeen(m);
  }
  const newsOf = (it: ItemSummary) => itemNews(it, getSeen()[it.short_id], getStatusSeen()[it.short_id]);
  // The list shows every item's status pill, so leaving it counts as "seen"
  // for all of them (setView, closeApi). Not on render: the rows keep their
  // news dots while the customer is looking.
  function markAllStatusesSeen() {
    if (!items) return;
    const m = getStatusSeen();
    for (const it of items) m[it.short_id] = it.status;
    writeStatusSeen(m);
  }

  // ── What's new watermark ───────────────────────────────────
  // The newest changelog date the customer has seen, per workspace + user;
  // entries published after it light the tab. Set when they leave the tab, so
  // the dots stay while they read. Same best-effort storage as the marks above.
  function peekKey(): string { return `crumb_peek:${config.workspace}:${userKey()}`; }
  function peekSeen(): string {
    try { return localStorage.getItem(peekKey()) ?? ""; } catch { return ""; }
  }
  function writePeekSeen(k: string) {
    try { localStorage.setItem(peekKey(), k); } catch { /* storage blocked */ }
  }
  function newsSeenKey(): string {
    return `crumb_news_seen:${config.workspace}:${userKey()}`;
  }
  function newsSeenAt(): string | null {
    try { return localStorage.getItem(newsSeenKey()); } catch { return null; }
  }
  function markNewsSeen() {
    const newest = news?.[0]?.published_at; // the API lists newest first
    if (!newest) return;
    try { localStorage.setItem(newsSeenKey(), newest); } catch { /* storage blocked */ }
  }

  // Carry the marks over from the keys before these, once, so an update
  // doesn't light every thread already read. A customer with the old reply
  // map is a returning one: seed theirs (marks already on the new key, from a
  // thread opened before the list loaded, win). Status marks filed every token
  // customer under ":jwt". New customers have neither and start empty.
  function adoptLegacyMarks(list: ItemSummary[]) {
    const oldSeen = `crumb_seen:${config.workspace}:${config.userEmail || "jwt"}`;
    const oldStatus = `crumb_status_seen:${config.workspace}:jwt`;
    try {
      if (localStorage.getItem(oldSeen) !== null) {
        seenCache = { ...seedSeen(list), ...getSeen() };
        localStorage.setItem(seenKey(), JSON.stringify(seenCache));
        localStorage.removeItem(oldSeen);
      }
      const statuses = config.jwt ? JSON.parse(localStorage.getItem(oldStatus) || "null") : null;
      if (statuses) {
        statusSeenCache = { ...statuses, ...getStatusSeen() };
        localStorage.setItem(statusSeenKey(), JSON.stringify(statusSeenCache));
        localStorage.removeItem(oldStatus);
      }
    } catch { /* storage blocked or unreadable: nothing to carry */ }
  }

  // ── drafts (outlive a reload, an expired session, a Back tap) ──
  // sessionStorage per workspace + customer: the compose form and each reply
  // box, until that send succeeds. A sign-out or user switch drops them.
  type Drafts = { compose?: { type: ItemType; title: string; body: string }; replies?: Record<string, string> };
  function userKey(): string { return config.jwt ? jwtSub(config.jwt) : config.userEmail; }
  function hasRecordConsent(): boolean { return recordChoice(userKey(), config.recordNetworkBodies) === "on"; }
  function draftKey(): string { return `crumb_draft:${config.workspace}:${userKey()}`; }
  function readDrafts(): Drafts {
    try { return JSON.parse(sessionStorage.getItem(draftKey()) || "{}") || {}; } catch { return {}; }
  }
  function editDrafts(fn: (d: Drafts) => void): void {
    const d = readDrafts();
    fn(d);
    try { sessionStorage.setItem(draftKey(), JSON.stringify(d)); } catch { /* storage blocked: the draft lives in memory only */ }
  }

  // ── network ────────────────────────────────────────────
  function authHeaders(): Record<string, string> {
    return config.jwt ? { Authorization: `Bearer ${config.jwt}` } : {};
  }
  function withAuthParams(u: URL): URL {
    // When a JWT is in flight, the server reads identity from claims —
    // no need to pass workspace/email on the wire.
    if (!config.jwt) {
      u.searchParams.set("workspace", config.workspace);
      u.searchParams.set("email", config.userEmail);
    }
    return u;
  }
  function authBody(extra: Record<string, unknown>): string {
    // For POSTs, JWT identity replaces the body fields. In fallback mode,
    // we still send workspace_slug + account_user_email + account_name so
    // the server can upsert and auth.
    if (config.jwt) return JSON.stringify(extra);
    return JSON.stringify({
      workspace_slug: config.workspace,
      account_user_email: config.userEmail,
      account_user_name: config.userName,
      account_name: config.accountName,
      ...extra,
    });
  }

  // One door for every API call: identity on the wire, JSON back, and on
  // failure an Error whose message is customer copy (`code` keeps the raw one).
  type ApiError = Error & { code?: string };
  async function call(path: string, method = "GET", body?: string | FormData): Promise<any> {
    const gen = epoch;
    const jwt = config.jwt;
    const u = new URL(`${config.apiBase}/api/v1/${path}`);
    if (method === "GET") withAuthParams(u);
    const headers = authHeaders();
    if (typeof body === "string") headers["Content-Type"] = "application/json";
    let res: Response | undefined;
    let data: any = {};
    try {
      res = await fetch(u.toString(), { method, headers, body });
      data = await res.json().catch(() => ({}));
    } catch { /* offline, DNS, CORS: no response at all */ }
    // The customer changed mid-flight: never settle, so the last customer's
    // data (or error) can't paint the new one's panel. ponytail: the caller's
    // `finally` never runs either, so forgetUser() resets that state itself;
    // an AbortController per identity if a caller ever needs cleanup.
    if (gen !== epoch) return new Promise(() => {});
    if (res?.ok) return data;
    const code = !res ? "network" : typeof data?.error === "string" ? data.error : "";
    if (code === "jwt_expired" && jwt) tokenExpired(jwt);
    throw Object.assign(new Error(friendlyError(code, res?.status)), { code });
  }

  // Error state for a failed call. Anything that isn't an API error (a bug)
  // still gets plain copy.
  function failed(err: unknown): Extract<AsyncState, { kind: "error" }> {
    const code = (err as ApiError)?.code;
    return { kind: "error", code, message: code === undefined ? friendlyError("") : (err as Error).message };
  }

  function tokenExpired(jwt: string) {
    // A late answer for an older token, or the host already heard about this one.
    if (jwt !== config.jwt || expiredJwt === jwt) return;
    expiredJwt = jwt;
    for (const cb of expiredListeners) { try { cb(); } catch { /* host cb */ } }
  }

  // The replay session to link: the one this tab started on this customer's
  // consent, while it stands. Withdrawing consent (or signing out) forgets the
  // token, so the next session, or customer, never inherits a recording.
  function replayToken(): string | undefined {
    const token = window.__crumbRecord__?.getSessionToken?.();
    return token && hasRecordConsent() && token === storedSessionToken() ? token : undefined;
  }

  // Session record, once /me says this workspace records: until the customer
  // consents the recorder keeps the last two minutes in this tab's memory
  // only; consent sends those and records on under this tab's session.
  function syncRecorder() {
    const rec = window.__crumbRecord__;
    if (!rec || !me?.workspace.session_record_enabled || config.recordOff) return;
    const opts = { apiBase: config.apiBase, workspaceSlug: config.workspace, captureBodies: config.recordNetworkBodies };
    const choice = recordChoice(userKey(), config.recordNetworkBodies);
    if (choice === "on") rec.start({ ...opts, sessionToken: getOrCreateSessionToken() });
    // They said no: nothing is kept, not even in memory, until they turn it on again.
    else if (choice === "off") { try { rec.stop(); } catch { /* ignore */ } }
    else rec.buffer?.(opts);
  }

  // ── usage events (crumb.track) ─────────────────────────────
  // Buffered and flushed in batches — same philosophy as the recorder's chunk
  // flushing (timer + on unload). Dropped past a cap so a chatty host can't
  // grow memory unbounded; no-ops until /me confirms tracking is enabled.
  type QueuedEvent = { name: string; props: Record<string, unknown>; ts: string; page_url: string };
  const USAGE_MAX_BUFFER = 100; // hard cap on buffered events
  const USAGE_BATCH = 25;       // flush at this many…
  const USAGE_FLUSH_MS = 5000;  // …or this often
  let usageBuffer: QueuedEvent[] = [];
  let usageFlushTimer: ReturnType<typeof setTimeout> | null = null;

  function track(name: string, props?: Record<string, unknown>) {
    if (typeof name !== "string" || !name) return;
    const ev: QueuedEvent = {
      name: name.slice(0, 64),
      props: props && typeof props === "object" && !Array.isArray(props) ? props : {},
      ts: new Date().toISOString(),
      page_url: redactUrl(location.href),
    };
    if (usageBuffer.length >= USAGE_MAX_BUFFER) usageBuffer.shift(); // drop oldest
    usageBuffer.push(ev);
    if (usageBuffer.length >= USAGE_BATCH) flushUsage();
    else if (!usageFlushTimer) usageFlushTimer = setTimeout(flushUsage, USAGE_FLUSH_MS);
  }

  function flushUsage() {
    if (usageFlushTimer) { clearTimeout(usageFlushTimer); usageFlushTimer = null; }
    if (!usageBuffer.length) return;
    if (!me?.workspace.usage_tracking_enabled) {
      // /me still loading → keep waiting; resolved-and-off → drop so the
      // buffer can't accumulate forever.
      if (meState.kind === "loading") usageFlushTimer = setTimeout(flushUsage, USAGE_FLUSH_MS);
      else usageBuffer = [];
      return;
    }
    const batch = usageBuffer;
    usageBuffer = [];
    // Tie to a replay session only when one exists (recorder running) — mirrors
    // how submitNew links the session token. Null otherwise.
    const body = authBody({ events: batch, session_token: replayToken() });
    try {
      // keepalive so an unload-time flush still lands.
      fetch(`${config.apiBase}/api/v1/usage-events`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body,
        keepalive: true,
      }).catch(() => { /* best-effort */ });
    } catch { /* ignore */ }
  }

  // A refresh (every open) leaves the rows alone when nothing changed: a
  // rebuild landing mid-click swaps the row under the pointer, and the click
  // never arrives. ponytail: a list that did change still rebuilds; hold
  // renders while a pointer is down if that ever bites.
  async function fetchList() {
    const shown = items !== null && listState.kind !== "error";
    const before = JSON.stringify(items);
    listState = { kind: "loading" };
    if (!shown) render(); // the skeleton, or the error banner going
    try {
      items = (await call("items")).items as ItemSummary[];
      adoptLegacyMarks(items);
      listState = { kind: "idle" };
    } catch (err) {
      // Trusted-email installs (no JWT) create the customer on their first
      // submission, so until then the list is empty, not a sign-in failure.
      if (!config.jwt && (err as ApiError).code === "user_not_found") {
        items = [];
        listState = { kind: "idle" };
      } else {
        listState = failed(err);
      }
    }
    if (shown && listState.kind === "idle" && JSON.stringify(items) === before) return;
    render();
  }

  async function fetchMe() {
    meState = { kind: "loading" };
    render();
    try {
      me = await call("me") as Me;
      meState = { kind: "idle" };
      // Refresh the launcher's colors/edge in place (revealing it if a stale
      // cache had it hidden), and cache them so the next visit paints them
      // before /me answers.
      const w = me.workspace;
      settleLauncher({
        dot: w.accent ?? null,
        bg: w.launcher_bg ?? null,
        edge: w.launcher_edge ?? null,
        visibility: w.launcher_visibility ?? null,
        offsetY: w.launcher_offset_y ?? null,
      });
      writeCachedBrand({
        accent: w.accent,
        launcher_bg: w.launcher_bg,
        launcher_edge: w.launcher_edge,
        launcher_visibility: w.launcher_visibility,
        launcher_offset_y: w.launcher_offset_y,
      });
      // The recorder loads now, so the minutes before a customer writes
      // in are there to send if they consent. Nothing leaves the page until
      // they turn the switch on in the compose form (or did earlier this tab).
      if (w.session_record_enabled && !config.recordOff) loadRecorder(config.apiBase, syncRecorder);
    } catch (err) {
      meState = failed(err);
    }
    render();
  }

  // `quiet`: the thread on screen again (fresh file links), without the skeleton.
  async function fetchThread(shortId: string, quiet = false) {
    if (!quiet) {
      threadState = { kind: "loading" };
      thread = null;
      // Fresh thread → drop any close prompt/error left over from another item.
      closeConfirm = false;
      closeState = { kind: "idle" };
      render();
    }
    try {
      const data = await call(`items/${encodeURIComponent(shortId)}`) as ThreadData;
      // The customer opened another thread meanwhile: that one's answer paints.
      if (view.kind === "thread" && view.shortId !== shortId) return;
      thread = data;
      threadState = { kind: "idle" };
      // Viewing the thread clears its unread state: snapshot its vendor
      // replies (the list's vendor_reply_count units) so the launcher badge
      // drops this item, even on a deep-link open before the list loads.
      markThreadSeen(shortId, (thread.messages ?? []).filter(m => m.kind === "vendor").length);
      // The thread shows its status too — clears this item's status news.
      if (thread.item?.status) markStatusSeen(shortId, thread.item.status);
    } catch (err) {
      // A slow failure for a thread the customer already left can't cover the one they're on.
      if (view.kind !== "thread" || view.shortId === shortId) threadState = failed(err);
    }
    render();
    watchFix();
  }

  // While a fix is on its way, or may be about to start, the open thread follows it. A failed look is
  // skipped: the next one tries again.
  const FIX_POLL_MS = 4000;
  let fixTimer: ReturnType<typeof setTimeout> | undefined;
  function watchFix() {
    clearTimeout(fixTimer);
    const step = thread?.item.fix_step;
    if (step ? step === "shipped" : !thread?.item.fix_pending) return;
    const shortId = thread!.item.short_id;
    const here = () => open && view.kind === "thread" && view.shortId === shortId && thread?.item.short_id === shortId;
    fixTimer = setTimeout(async () => {
      if (!here()) return;
      if (!document.hidden) {
        const next = await call(`items/${encodeURIComponent(shortId)}`).catch(() => null) as ThreadData | null;
        if (!here()) return;
        const now = thread!;
        if (next && (next.item.fix_step !== now.item.fix_step || next.item.status !== now.item.status || next.messages.length !== now.messages.length)) {
          thread = next;
          markThreadSeen(shortId, next.messages.filter(m => m.kind === "vendor").length);
          markStatusSeen(shortId, next.item.status);
          items = items?.map(it => (it.short_id === shortId ? { ...it, status: next.item.status } : it)) ?? null;
          if (next.item.fix_step) say(t.fixSteps[next.item.fix_step]);
          render();
        } else if (next) now.item.fix_pending = next.item.fix_pending;
      }
      watchFix();
    }, FIX_POLL_MS);
  }

  function fixStepsHtml(step: FixStep | null | undefined): string {
    if (!step) return "";
    const at = FIX_STEPS.indexOf(step);
    return `<ol class="fix-steps">${FIX_STEPS.map((s, i) => {
      const done = i < at || step === "shipped";
      return `<li class="${done ? "done" : i === at ? "now" : ""}"${i === at ? ` aria-current="step"` : ""}><span class="fix-dot">${done ? ICONS.check : ""}</span>${t.fixSteps[s]}</li>`;
    }).join("")}</ol>`;
  }

  async function fetchRoadmap() {
    roadmapState = { kind: "loading" };
    render();
    try {
      roadmap = await call("roadmap") as RoadmapData;
      roadmapState = { kind: "idle" };
    } catch (err) {
      roadmapState = failed(err);
    }
    render();
  }

  async function fetchNews() {
    newsState = { kind: "loading" };
    try {
      news = (await call("changelog")).entries as NewsEntry[];
      newsState = { kind: "idle" };
    } catch (err) {
      newsState = failed(err); // no tab; the next open tries again
    }
    render();
  }

  async function toggleFollow(initiativeId: string, follow: boolean) {
    const flip = (on: boolean) => {
      for (const k of LANES) {
        const e = laneOf(k).find(x => x.id === initiativeId);
        if (e) e.following = on;
      }
    };
    // Optimistic, and rolled back with a plain why when the server says no.
    followMsg = null;
    flip(follow);
    render();
    try {
      await call("roadmap", "POST", authBody({ initiative_id: initiativeId, follow }));
    } catch (err) {
      flip(!follow);
      followMsg = failed(err).message;
      render();
    }
  }

  // ── customer notification prefs ──
  async function saveNotif(patch: Partial<NotifPrefs>) {
    if (!me) return;
    if (!me.notifications) me.notifications = { replies: true, status: true, roadmap: true, unsubscribed_all: false };
    Object.assign(me.notifications, patch); // optimistic
    render();
    try {
      await call("notifications", "POST", authBody(patch));
    } catch {
      void fetchMe(); // fall back to server truth
    }
  }

  // ── customer chat channel (account admins) ──
  // A Slack/Teams channel incoming webhook on the account, so vendor replies,
  // status changes and roadmap updates also land in the customer's own
  // workspace. The server lists them masked (host/…last4), never the secret.
  // JWT installs only: the endpoint has no trusted-email fallback.
  const CHANNEL_LABEL = { slack: "Slack", teams: "Teams" } as const;
  function channelError(err: unknown): string {
    const code = (err as ApiError).code;
    return code === "invalid_url" ? t.errWebhook
      : code === "forbidden" ? t.errAdminOnly
      : failed(err).message;
  }

  async function fetchChannels() {
    channelsState = { kind: "loading" };
    render();
    try {
      channels = await call("account/integrations/webhook");
      channelsState = { kind: "idle" };
    } catch (err) {
      channelsState = failed(err);
    }
    render();
  }

  // Reads the inputs (shown only for channels not yet connected) on submit. A
  // URL stays in its box (channelDraft) until its save succeeds.
  async function saveChannels() {
    const urls = (["slack", "teams"] as const)
      .map(p => [p, panel.querySelector<HTMLInputElement>(`input[data-act="${p}-webhook"]`)?.value.trim() ?? ""] as const)
      .filter(([, url]) => url);
    if (!urls.length) { channelMsg = t.pasteWebhook; render(); return; }
    channelMsg = t.channelSaved;
    for (const [provider, url] of urls) {
      try {
        await call("account/integrations/webhook", "POST", authBody({ provider, url }));
        channelDraft[provider] = "";
      } catch (err) {
        channelMsg = channelError(err);
      }
    }
    await fetchChannels();
  }

  async function removeChannel(provider: "slack" | "teams") {
    try {
      await call(`account/integrations/webhook?provider=${provider}`, "DELETE");
      channelMsg = t.channelRemoved(CHANNEL_LABEL[provider]);
    } catch (err) {
      channelMsg = channelError(err);
    }
    await fetchChannels();
  }

  // ── account member management (admins) ──
  async function setMemberRole(id: string, role: "admin" | "member") {
    if (!me) return;
    memberMsg = null;
    const m = me.members.find(x => x.id === id);
    const prev = m?.role;
    if (m) { m.role = role; render(); }
    try {
      await call("members", "PATCH", authBody({ target_user_id: id, role }));
    } catch (err) {
      if (m && prev) m.role = prev;
      memberMsg = (err as ApiError).code === "last_admin" ? t.errLastAdmin : t.errRole;
      render();
    }
  }

  async function removeMember(id: string) {
    if (!me) return;
    memberMsg = null;
    const idx = me.members.findIndex(x => x.id === id);
    if (idx < 0) return;
    const removed = me.members[idx]!;
    me.members.splice(idx, 1);
    me.account.member_count = Math.max(0, me.account.member_count - 1);
    render();
    try {
      await call("members", "DELETE", authBody({ target_user_id: id }));
      say(t.removed(removed.name));
    } catch (err) {
      const code = (err as ApiError).code;
      me.members.splice(idx, 0, removed);
      me.account.member_count += 1;
      memberMsg = code === "has_items" ? t.errHasItems : code === "last_admin" ? t.errLastAdmin : t.errRemove;
      render();
    }
  }

  // Where the customer was when they wrote in, so the vendor never has to ask
  // (shown in the thread's Details card). Secrets come out of the URLs here
  // and again on the server.
  function submissionContext() {
    return {
      page_url: config.pageDetails ? redactUrl(location.href) : location.origin + location.pathname,
      page_title: config.pageDetails ? document.title || undefined : undefined,
      referrer: config.pageDetails && document.referrer ? redactUrl(document.referrer) : undefined,
      user_agent: navigator.userAgent,
      os: currentOs(),
      viewport: { w: window.innerWidth, h: window.innerHeight },
      locale: navigator.language,
      app_version: appVersion || undefined,
      channel: appChannel || undefined,
      platform: appPlatform || undefined,
      device: appDevice || undefined,
    };
  }

  async function submitNew(v: Extract<View, { kind: "compose" }>) {
    if (submitState.kind === "loading" || uploadingAttachment || voice.kind !== "idle") return; // a second Cmd+Enter mid-send
    const note = voiceNote;
    if (!v.title.trim() && !note) {
      submitState = { kind: "error", message: friendlyError("missing_title") };
      render();
      return;
    }
    submitState = { kind: "loading" };
    render();
    const gen = epoch;
    try {
      // With a recording on, what it holds goes up first (a few seconds at
      // most), and its token rides along to link it; chunks that land later
      // join it. Files ride on the first message.
      if (replayToken()) await Promise.race([window.__crumbRecord__?.flush?.(), new Promise(r => setTimeout(r, 3000))]);
      if (gen !== epoch) return; // the customer changed while it sent: forgetUser reset the form
      const token = replayToken();
      // Kept across a failed send, so a second try doesn't upload it twice.
      if (note && !note.id) note.id = (await call("uploads", "POST", fileForm(new File([note.blob], note.name, { type: note.blob.type })))).id;
      const title = v.title.trim() || "Voice note"; // the API's placeholder: Crumb replaces it
      const data = await call("items", "POST", authBody({ type: note && !v.body.trim() && !typed ? undefined : v.type, title, voice: note ? true : undefined, body: v.body.trim(), session_token: token, context: submissionContext(), logs: config.captureLogs && !me?.workspace.logs_off ? recentLogs() : undefined, attachment_ids: [...(note ? [note.id] : []), ...pendingAttachments.map(a => a.id)] }));
      const sid: string = data.short_id;
      pendingAttachments = [];
      attachmentError = null;
      dropVoice();
      editDrafts(d => { delete d.compose; });
      // Their own new request is not news to them.
      markThreadSeen(sid, 0);
      markStatusSeen(sid, "open");
      // Swap the form out before Send re-enables, so a second click can't
      // post the same request again: the request itself opens, which shows it
      // was sent, where replies land and how far a fix is.
      submitState = { kind: "idle" };
      justSent = sid;
      // Listed at once, in the menu; fetchList()
      // below brings the server's own row.
      const at = new Date().toISOString();
      items = [{ short_id: sid, title: v.title.trim() || t.voiceNote, body: v.body, type: v.type, status: "open", created_at: at, updated_at: at, reply_count: 1 }, ...(items ?? [])];
      side = "list";
      say(`${t.feedbackSent}.`);
      setView({ kind: "thread", shortId: sid, reply: "" });
      void fetchThread(sid);
      void fetchList();
      // The server links a token to one report: the next one records anew.
      if (token && endLinkedSession(userKey(), token)) syncRecorder();
    } catch (err) {
      submitState = failed(err);
      render();
    }
  }

  async function submitReply(v: Extract<View, { kind: "thread" }>) {
    if (submitState.kind === "loading" || uploadingAttachment) return;
    if (!v.reply.trim() && pendingAttachments.length === 0) return;
    submitState = { kind: "loading" };
    render();
    try {
      const attachmentIds = pendingAttachments.map(a => a.id);
      await call(`items/${encodeURIComponent(v.shortId)}`, "POST", authBody({ body: v.reply.trim(), attachment_ids: attachmentIds }));
      submitState = { kind: "idle" };
      pendingAttachments = [];
      attachmentError = null;
      editDrafts(d => { if (d.replies) delete d.replies[v.shortId]; });
      view = { kind: "thread", shortId: v.shortId, reply: "" };
      say(t.replySent);
      await fetchThread(v.shortId);
    } catch (err) {
      submitState = failed(err);
      render();
    }
  }

  // Close ("resolve") the open request. The customer is telling us they're all
  // set; the server flips the item to "resolved" and notifies the vendor. We
  // refetch so the thread reflects the closed loop (and the affordance hides).
  async function closeRequest(v: Extract<View, { kind: "thread" }>) {
    closeConfirm = false;
    closeState = { kind: "loading" };
    render();
    try {
      await call(`items/${encodeURIComponent(v.shortId)}/close`, "POST", authBody({}));
      closeState = { kind: "idle" };
      say(t.requestClosed);
      await fetchThread(v.shortId);
    } catch (err) {
      closeState = failed(err);
      render();
    }
  }

  function fileForm(file: File): FormData {
    const form = new FormData();
    form.append("file", file);
    // resolveCustomer on the upload endpoint reads from these form
    // fields when no JWT is present — matches the existing widget
    // trusted-email path.
    if (!config.jwt) {
      form.append("workspace_slug", config.workspace);
      form.append("account_user_email", config.userEmail);
      // A first-time customer has no row yet: these let the server create
      // it, as POST /items does, so compose can attach before the first send.
      if (config.accountName) form.append("account_name", config.accountName);
      if (config.userName) form.append("account_user_name", config.userName);
    }
    return form;
  }

  // ── voice note: talk, and the form fills itself in ─────────
  const voiceOn = () => !!me?.workspace.voice && !config.voiceOff && canRecord();

  // Microphone off, recording gone.
  function dropVoice() {
    if (voice.kind === "recording") { clearInterval(voice.tick); voice.rec?.cancel(); }
    voice = { kind: "idle" };
    voiceNote = null;
    voiceFilled = typed = false;
    voiceError = null;
  }

  async function recordVoice() {
    if (voice.kind !== "idle" || submitState.kind === "loading") return;
    dropVoice();
    submitState = { kind: "idle" };
    // rec is null while the browser asks for the microphone.
    const mine: Listening = { kind: "recording", rec: null };
    voice = mine;
    render();
    let rec: Recording;
    try { rec = await startRecording(); } catch {
      if (voice !== mine) return;
      voice = { kind: "idle" };
      voiceError = t.errMic;
      render();
      return;
    }
    if (voice !== mine) { rec.cancel(); return; } // they cancelled or left meanwhile
    mine.rec = rec;
    mine.tick = setInterval(() => {
      const el = panel.querySelector("[data-voice-time]");
      if (el) el.textContent = clock(rec.seconds());
      if (rec.seconds() >= MAX_SECONDS) void finishVoice();
    }, 500);
    moveFocus = '[data-act="voice-done"]';
    render();
  }

  async function finishVoice() {
    if (voice.kind !== "recording" || !voice.rec) return;
    const { rec, tick } = voice;
    clearInterval(tick);
    const mine = voice = { kind: "working" as const };
    moveFocus = '[data-act="voice-cancel"]';
    render();
    const note = await rec.stop();
    if (voice !== mine) return;
    try {
      const d = await call("voice-drafts", "POST", fileForm(new File([note.blob], note.name, { type: note.blob.type })));
      if (voice !== mine || view.kind !== "compose") return;
      // What they had typed stays; the note goes under it.
      const typedBody = view.body.trim();
      const type: ItemType = !typed && TYPES.includes(d.type) ? d.type : view.type;
      const title = view.title.trim() || String(d.title ?? "");
      const body = [typedBody, String(d.body ?? "")].filter(Boolean).join("\n\n");
      view = { ...view, type, title, body };
      editDrafts(x => { x.compose = { type, title, body }; });
      voiceNote = note;
      voiceFilled = true;
      say(t.voiceFilled);
      moveFocus = 'input[data-act="title"]';
    } catch (err) {
      if (voice !== mine) return;
      const { code } = err as ApiError;
      if (code === "no_speech") voiceError = t.errNoSpeech;
      else { voiceNote = note; voiceError = t.errVoice; }
      moveFocus = '[data-act="voice"], [data-act="voice-remove"]';
    }
    voice = { kind: "idle" };
    render();
  }

  // The first thing on the form: the button, then the running recording, then
  // the note itself.
  function voiceHtml(): string {
    if (!voiceOn() && !voiceNote) return "";
    const err = voiceError ? `<div class="err" data-live>${voiceError}</div>` : "";
    if (voice.kind === "recording") return `
        <div class="voice live">
          <span class="voice-dot" aria-hidden="true"></span>
          <span class="voice-time" data-voice-time role="timer">${clock(voice.rec?.seconds() ?? 0)}</span>
          <button class="outline" data-act="voice-cancel">${t.cancel}</button>
          <button class="primary" data-act="voice-done"${voice.rec ? "" : ` aria-disabled="true"`}>${ICONS.check}<span>${t.voiceDone}</span></button>
        </div>`;
    if (voice.kind === "working") return `
        <div class="voice">
          <span class="voice-wait" data-live>${t.voiceWorking}</span>
          <button class="outline" data-act="voice-cancel">${t.cancel}</button>
        </div>`;
    if (voiceNote) return `
        <div class="voice">
          ${ICONS.mic}
          <span class="voice-name">${t.voiceNote} · ${clock(voiceNote.seconds)}</span>
          <button class="ghost" data-act="voice-remove" aria-label="${escapeHtml(t.removeName(t.voiceNote))}">${ICONS.x}</button>
        </div>
        ${voiceFilled ? `<p class="voice-hint">${t.voiceFilled}</p>` : err}`;
    return `
        <button class="outline voice-start" data-act="voice">${ICONS.mic}<span>${t.voiceRecord}</span></button>
        ${err}`;
  }

  // One upload path (and the server's limits) for every composer's files.
  async function uploadFile(file: File) {
    const box = attachFor;
    uploadingAttachment = true;
    render();
    try {
      const data = await call("uploads", "POST", fileForm(file));
      // The customer may have moved to another composer while it uploaded.
      if (attachFor === box) {
        pendingAttachments.push({
          id: data.id,
          filename: data.filename,
          content_type: data.content_type,
          size_bytes: data.size_bytes,
        });
        say(t.attached(data.filename));
      }
    } catch (err) {
      attachmentError = failed(err).message;
    } finally {
      uploadingAttachment = false;
      render();
    }
  }

  function pickAndUploadAttachment() {
    if (uploadingAttachment) return;
    attachmentError = null;
    const input = document.createElement("input");
    input.type = "file";
    input.style.display = "none";
    input.onchange = () => { const file = input.files?.[0]; if (file) void uploadFile(file); };
    input.click();
  }

  // One frame of the screen, window or tab the customer picks, as a PNG. Only
  // ever on their click, and the browser asks what to share every time. The
  // widget steps out of the frame so it doesn't cover what they're showing.
  async function captureScreenshot() {
    if (uploadingAttachment) return;
    attachmentError = null;
    let stream: MediaStream | undefined;
    let shot: Blob | null = null;
    try {
      // Offer this tab first where the browser can (Chrome); others ignore it.
      const opts = { video: true, preferCurrentTab: true, selfBrowserSurface: "include" };
      stream = await navigator.mediaDevices.getDisplayMedia(opts);
      const video = document.createElement("video");
      video.muted = true;
      video.srcObject = stream;
      await video.play();
      host.style.opacity = "0";
      await new Promise(r => setTimeout(r, 300)); // a few frames for the capture to catch up
      // Capped at 2560px a side so a 5K screen stays under the upload limit.
      const scale = Math.min(1, 2560 / Math.max(video.videoWidth, video.videoHeight, 1));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
      shot = await new Promise<Blob | null>(r => canvas.toBlob(r, "image/png"));
      if (!shot) throw new Error("no frame");
    } catch (err) {
      // Closing the picker isn't a failure worth a message.
      if ((err as Error)?.name !== "NotAllowedError") attachmentError = t.errCapture;
    } finally {
      stream?.getTracks().forEach(t => t.stop());
      host.style.opacity = "";
    }
    if (shot) shot = await annotate(shot);
    if (shot) await uploadFile(new File([shot], "screenshot.png", { type: "image/png" }));
    else render();
  }

  // Before a capture uploads, the customer can drag boxes around what matters.
  // Attach sends the frame with its boxes (or as it was, with none); Cancel or
  // Escape drops it. A modal of its own over the page, beside the panel.
  async function annotate(shot: Blob): Promise<Blob | null> {
    const img = new Image();
    const url = URL.createObjectURL(shot);
    try {
      img.src = url;
      await img.decode();
    } catch { URL.revokeObjectURL(url); return shot; }
    const box = document.createElement("div");
    box.className = "annot";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-label", t.annotateTitle);
    box.innerHTML = `
      <div class="annot-bar">
        <span class="annot-hint">${t.annotateHint}</span>
        <button class="outline" data-a="undo">${t.undo}</button>
        <button class="outline" data-a="cancel">${t.cancel}</button>
        <button class="primary" data-a="done">${t.attachShot}</button>
      </div>
      <canvas></canvas>`;
    const canvas = box.querySelector("canvas")!;
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d")!;
    const rects: Array<[number, number, number, number]> = [];
    const line = Math.max(3, Math.round(canvas.width / 400));
    const draw = (extra?: [number, number, number, number]) => {
      ctx.drawImage(img, 0, 0);
      ctx.strokeStyle = "#E0603B";
      ctx.lineWidth = line;
      for (const r of extra ? [...rects, extra] : rects) ctx.strokeRect(...r);
    };
    draw();
    // Pointer position in the image's own pixels (the canvas is scaled to fit).
    const at = (e: PointerEvent): [number, number] => {
      const b = canvas.getBoundingClientRect();
      return [(e.clientX - b.left) * canvas.width / b.width, (e.clientY - b.top) * canvas.height / b.height];
    };
    let start: [number, number] | null = null;
    const span = (e: PointerEvent): [number, number, number, number] => {
      const [x, y] = at(e);
      return [Math.min(start![0], x), Math.min(start![1], y), Math.abs(x - start![0]), Math.abs(y - start![1])];
    };
    canvas.addEventListener("pointerdown", e => { start = at(e); canvas.setPointerCapture(e.pointerId); });
    canvas.addEventListener("pointermove", e => { if (start) draw(span(e)); });
    canvas.addEventListener("pointerup", e => {
      if (!start) return;
      const r = span(e);
      start = null;
      if (r[2] > 4 && r[3] > 4) rects.push(r);
      draw();
    });
    const prevFocus = shadow.activeElement as HTMLElement | null;
    shadow.appendChild(box);
    (box.querySelector('[data-a="done"]') as HTMLElement).focus();
    const result = await new Promise<Blob | null>(done => {
      const finish = (v: "done" | "cancel") => {
        if (v === "cancel") return done(null);
        if (!rects.length) return done(shot);
        canvas.toBlob(b => done(b ?? shot), "image/png");
      };
      box.addEventListener("click", e => {
        const a = (e.target as HTMLElement).closest<HTMLElement>("[data-a]")?.dataset.a;
        if (a === "undo") { rects.pop(); draw(); }
        else if (a === "cancel" || a === "done") finish(a);
      });
      box.addEventListener("keydown", e => {
        e.stopPropagation(); // the panel's own Escape and Tab handling stays out
        if (e.key === "Escape") finish("cancel");
        else if (e.key === "Tab") {
          const btns = Array.from(box.querySelectorAll<HTMLElement>("button"));
          const i = btns.indexOf(shadow.activeElement as HTMLElement);
          const next = btns[(i + (e.shiftKey ? btns.length - 1 : 1)) % btns.length];
          e.preventDefault();
          next?.focus();
        }
      });
    });
    box.remove();
    URL.revokeObjectURL(url);
    prevFocus?.focus();
    return result;
  }

  function removePendingAttachment(id: string) {
    pendingAttachments = pendingAttachments.filter(a => a.id !== id);
    render();
  }

  function humanBytes(b: number): string {
    const [B, KB, MB] = t.sizeUnits;
    const n = (v: number, digits: number) => v.toLocaleString(lc.locale, { maximumFractionDigits: digits });
    return b < 1024 ? `${n(b, 0)} ${B}` : b < 1048576 ? `${n(b / 1024, 0)} ${KB}` : `${n(b / 1048576, 1)} ${MB}`;
  }

  // "3 days ago", with the full date and time on hover.
  function timeHtml(iso: string, cls: string): string {
    return `<time class="${cls}" datetime="${escapeHtml(iso)}" title="${escapeHtml(when.exact(iso))}">${escapeHtml(when.ago(iso))}</time>`;
  }

  // ── render ─────────────────────────────────────────────
  function render() {
    const opening = open && !panel.classList.contains("open");
    panel.classList.toggle("open", open);
    panel.classList.toggle("expanded", open && expanded);
    scrim.classList.toggle("show", open && expanded);
    // Closed means gone for keyboards and screen readers too, not just see-through.
    panel.inert = !open;
    if (open) panel.removeAttribute("aria-hidden");
    else panel.setAttribute("aria-hidden", "true");
    launcher.setAttribute("aria-expanded", String(open));

    // Loop news on the launcher: vendor replies the customer hasn't opened
    // plus customer-meaningful status moves (planned/progress/shipped/
    // declined) since they last saw the item. News = the ember dot + the
    // hover flag's event text.
    const newsItems = (items ?? []).filter(it => { const nw = newsOf(it); return nw.reply || nw.status; });
    const n = newsItems.length;
    notifyUnread(n);
    // Phrase the most recent event: "Maya replied" / "Shipped: Dark mode"
    // (the flag's CSS trims a long title; the spoken text keeps it whole).
    let phrase = "";
    let top: ItemSummary | null = null;
    if (n) {
      const eventAt = (it: ItemSummary) => new Date(it.last_event?.at ?? it.updated_at).getTime();
      top = newsItems.reduce((a, b) => (eventAt(b) > eventAt(a) ? b : a));
      phrase = newsPhrase(top, newsOf(top));
    }
    // News that arrived since the last look is read out; what was already
    // waiting at load is in the launcher's name instead.
    if (items && prevNews >= 0 && n > prevNews) say(n > 1 ? `${phrase}. ${t.updates(n)}.` : `${phrase}.`);
    prevNews = items ? n : -1;
    launcher.setAttribute("aria-label", launcherLabel(n));
    const hasNews = n > 0 && !open;
    launcher.dataset.state = hasNews ? "news" : "rest";
    countEl.hidden = !hasNews;
    countNumEl.textContent = hasNews ? (n > 99 ? "99+" : String(n)) : "";

    // The reply note: the newest news, once. Shown on this page until they act
    // on it; a later page load shows it again only for news it hasn't shown.
    const newsKey = top ? `${top.short_id}:${top.vendor_reply_count ?? 0}:${top.status}` : "";
    const seenKey = peekSeen();
    const showPeek = hasNews && !!top && !launcherHidden() && newsKey !== peekDismissed
      && (newsKey === peekShown || newsKey !== seenKey);
    if (showPeek && top && newsKey !== peekShown) { peekShown = newsKey; writePeekSeen(newsKey); }
    peek.dataset.short = top?.short_id ?? "";
    peekWho.textContent = phrase;
    peekWhat.textContent = top && newsOf(top).reply ? t.onItem(top.title) : "";
    peek.classList.toggle("show", showPeek);
    peek.inert = !showPeek;
    if (showPeek) peek.removeAttribute("aria-hidden"); else peek.setAttribute("aria-hidden", "true");

    if (!open) return;
    if (opening) lastSaid = ""; // reopened: say what's on screen again

    // The rebuild below replaces every control. Note where focus was, to put
    // it back on the same control (and caret) after. Focus the customer put on
    // the host page stays there, except when the panel is just opening.
    const prev = shadow.activeElement as HTMLInputElement | null;
    const inPanel = !!prev && panel.contains(prev);
    const key = inPanel ? controlKey(prev) : "";
    const caret = [prev?.selectionStart ?? 0, prev?.selectionEnd ?? 0] as const;
    const lost = !document.activeElement || document.activeElement === document.body;
    // The same view rebuilt (a follow, a toggle, a role change) keeps its
    // scroll, so an action low in a long list doesn't snap it to the top.
    settleView();
    const wide = wideScreen();
    const two = isTwo();
    const shown = view.kind === "thread" ? `thread:${view.shortId}` : view.kind === "setting" ? view.part : view.kind;
    const at = two ? [side, shown] : [shown];
    const scrolls = opening || at.length !== renderedAt.length ? []
      : Array.from(panel.querySelectorAll(".body"), (b, i) => at[i] === renderedAt[i] ? b.scrollTop : 0);
    renderedAt = at;
    // Closing a detail: it stays drawn while the panel slides shut over it.
    const wasTwo = panel.classList.contains("two");
    if (two || opening || !wide) leaving = null;
    else if (wasTwo) {
      leaving = panel.querySelector<HTMLElement>(".pane-main");
      if (leaving) {
        leaving.inert = true;
        leaving.setAttribute("aria-hidden", "true");
        leaving.querySelectorAll("[id], [data-act], [data-live]").forEach(el => { el.removeAttribute("id"); el.removeAttribute("data-act"); el.removeAttribute("data-live"); });
        const gone = leaving;
        gone.className = "pane-gone";
        setTimeout(() => { gone.remove(); if (leaving === gone) leaving = null; }, 300);
      }
    }
    panel.classList.toggle("wide", wide);
    panel.classList.toggle("two", two);
    // The form alone takes only the height it needs.
    panel.classList.toggle("fit", view.kind === "compose" && landing() && tabKeys().length < 2);

    if (wide) {
      // The menu, and beside it the open detail.
      panel.innerHTML = `<div class="pane-side"></div>${two ? `<div class="pane-main"></div>` : ""}`;
      if (leaving) panel.appendChild(leaving);
      root = panel.querySelector(".pane-side") as HTMLElement;
      if (two) renderMenu(side);
      else renderView();
    }
    if (two) {
      root = mainPane = panel.querySelector(".pane-main") as HTMLElement;
      renderView();
      // One failure (an expired session, say) fails both panes the same way:
      // say it once, on the left, so there is one Try again.
      const sideErr = panel.querySelector(".pane-side .empty p[data-live]");
      const mainErr = mainPane.querySelector(".empty p[data-live]");
      if (sideErr && mainErr && sideErr.textContent === mainErr.textContent) mainErr.closest(".empty")?.remove();
      mainPane = null;
    }
    root = panel;
    if (!wide) renderView();
    panel.querySelectorAll(".body").forEach((b, i) => { if (scrolls[i]) b.scrollTop = scrolls[i]!; });
    const scrollTop = scrolls.some(Boolean) ? 1 : 0;
    // Free Cloud workspaces carry a small "Powered by Crumb" link (the server
    // decides, lib/growth). It sits after the view, outside the tab order's
    // main path, and only an https link the server sent is ever used.
    const pb = me?.workspace.powered_by;
    if (pb && /^https:\/\//.test(pb) && !panel.querySelector(".powered")) {
      const a = document.createElement("a");
      a.className = "powered";
      a.href = pb;
      a.target = "_blank";
      a.rel = "noopener nofollow";
      a.textContent = "Powered by Crumb";
      (panel.querySelector(".pane-side") ?? panel).appendChild(a);
    }

    // Errors and confirmations (marked data-live) are announced once, when they appear.
    // Each part ends in a stop, so a heading and its line read as two sentences.
    const said = Array.from(panel.querySelectorAll("[data-live]"), el => (el.textContent ?? "").trim())
      .filter(Boolean).map(s => /[.!?…]$/.test(s) ? s : `${s}.`).join(" ");
    if (said !== lastSaid) { lastSaid = said; if (said) say(said); }

    const want = moveFocus;
    moveFocus = false;
    if (want ? opening || inPanel || lost : inPanel) {
      const same = want || !key ? undefined
        : Array.from(panel.querySelectorAll<HTMLInputElement>("[data-act], [id]")).find(el => controlKey(el) === key);
      if (same && !same.disabled) {
        // Where they'd scrolled wins over where focus sits (scrolled past, or
        // left on a tab: Safari doesn't focus a clicked button).
        same.focus({ preventScroll: scrollTop > 0 });
        try { same.setSelectionRange(caret[0], caret[1]); } catch { /* not a text field */ }
      } else {
        focusView(typeof want === "string" ? want : undefined);
      }
    }
  }

  function renderMenu(s: Side) {
    if (s === "roadmap") renderRoadmap();
    else if (s === "news") renderNews();
    else if (s === "settings") renderSettings();
    else renderList();
  }

  function renderView() {
    if (view.kind === "compose") renderCompose(view);
    else if (view.kind === "thread") renderThread(view);
    else if (view.kind === "setting") renderSetting(view.part);
    else renderMenu(view.kind);
  }

  // The view's first sensible control: a named one, else the text box where
  // typing is the point (the reply box only off touch screens), else the
  // selected tab or first button, so focus never falls out of the dialog.
  function focusView(sel?: string) {
    // Two panes: the detail is what just opened.
    const q = (s: string) => panel.querySelector<HTMLElement>(`.pane-main ${s}`) ?? panel.querySelector<HTMLElement>(s);
    const el = (sel && q(sel))
      || (view.kind === "compose" && !(coarse && landing()) && q('[data-act="title"]'))
      || (view.kind === "setting" && view.part === "channels" && ((!coarse && q(".body input")) || q('[data-act="back"]')))
      || (view.kind === "thread" && q(coarse ? '[data-act="back"]' : '[data-act="reply"]'))
      || q('.body button:not(:disabled):not([tabindex="-1"])') || q(".foot button:not(:disabled)")
      || q('[data-act="close"]');
    el?.focus();
  }

  // Tab and Shift+Tab cycle inside the open panel (it's aria-modal). Focus
  // the customer clicked out onto the host page is theirs; only focus in the
  // panel, or dropped to <body>, is held.
  function trapTab(e: KeyboardEvent) {
    const a = shadow.activeElement as HTMLElement | null;
    if (a ? !panel.contains(a) : document.activeElement !== document.body) return;
    const all = Array.from(panel.querySelectorAll<HTMLButtonElement>("a[href], button, input, textarea, [tabindex]"))
      .filter(el => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length > 0);
    // Between two controls (focus may sit on a heading outside the Tab
    // order), the browser's own order is right; past either end, wrap.
    const side = (pos: number) => !!a && all.some(el => a.compareDocumentPosition(el) & pos);
    const to = e.shiftKey ? (side(Node.DOCUMENT_POSITION_PRECEDING) ? null : all[all.length - 1])
      : (side(Node.DOCUMENT_POSITION_FOLLOWING) ? null : all[0]);
    if (to) { e.preventDefault(); to.focus(); }
  }

  // The tab strip and its panel. Arrow keys move between tabs (panel keydown);
  // only the selected tab is in the Tab order.
  function tabbed(active: Side, inner: string): string {
    const label = { list: noRequests() ? t.shareFeedback : t.yourFeedback, roadmap: t.roadmap, news: t.whatsNew, settings: "" };
    const tabs = tabKeys();
    // No tabs when there's nothing to switch between.
    if (tabs.length < 2) return inner;
    // What's new wears a dot while it has entries the customer hasn't seen.
    const seenAt = newsSeenAt();
    const unseen = active === "news" ? 0 : (news ?? []).filter(e => newsUnseen(e, seenAt)).length;
    const dot = unseen ? `<span class="news-dot" aria-hidden="true"></span><span class="sr-only">, ${t.updates(unseen)}</span>` : "";
    return `<div class="tabs" role="tablist">${tabs.map(k =>
        `<button class="tab" role="tab" id="crumb-tab-${k}" aria-controls="crumb-tabpanel" aria-selected="${k === active}" tabindex="${k === active ? 0 : -1}" data-act="tab" data-tab="${k}">${label[k]}${k === "news" ? dot : ""}</button>`).join("")}</div>
      <div class="tabpanel" role="tabpanel" id="crumb-tabpanel" aria-labelledby="crumb-tab-${active}">${inner}</div>`;
  }

  // Over tabs, whose panel this is (the vendor's name); with none, what it shows.
  function sideTitle(only: string): string {
    return tabKeys().length > 1 ? me?.workspace.name || t.feedback : only;
  }

  // Settings holds only what this customer can change; none of it, no gear.
  function settingParts(): SettingPart[] {
    const s: SettingPart[] = [];
    if (me?.email_enabled) s.push("email");
    if (me?.is_account_admin && config.jwt) s.push("channels");
    if (me?.is_account_admin && me.members.some(m => m.id !== me!.user.id)) s.push("members");
    return s;
  }
  const settingName = (p: SettingPart) => ({ email: t.email, channels: t.notifyChannel, members: t.members })[p];

  function header(title: string, withBack = false, expandable = false): string {
    const inMain = !!mainPane && root === mainPane;
    const back = `<button class="back" aria-label="${t.back}" data-act="back">${ICONS.back}</button>`;
    // A detail beside the menu closes back into it, from the side they share.
    if (inMain) return `
      <div class="head">
        <div class="title"><span id="crumb-title-main">${escapeHtml(title)}</span></div>
        ${back}
      </div>`;
    const gear = !withBack && settingParts().length > 0;
    return `
      <div class="head">
        ${withBack ? back : `<span class="brand-mark">${MARK}</span>`}
        <div class="title"><span id="crumb-title">${escapeHtml(title)}</span></div>
        ${gear ? `<button class="close" aria-label="${t.settings}" data-act="open-settings">${ICONS.gear}</button>` : ""}
        ${expandable && !wideScreen() ? `<button class="close" aria-label="${expanded ? t.collapse : t.expand}" data-act="toggle-expand">${expanded ? ICONS.collapse : ICONS.expand}</button>` : ""}
        <button class="close" aria-label="${t.close}" data-act="close">${ICONS.x}</button>
      </div>`;
  }

  function statusPillHtml(status: Status): string {
    return `<span class="status-pill"><span class="status-dot ${status}"></span>${t.statuses[status]}</span>`;
  }

  // A load that failed: plain copy and a way forward. Retrying can't fix a
  // request that isn't theirs (a forwarded link) or that's gone, so those
  // offer the customer's own list instead.
  function errorStateHtml(s: { message: string; code?: string }): string {
    const dead = s.code === "not_your_item" || s.code === "item_not_found";
    return `
      <div class="empty">
        <span class="icon warn">${ICONS.alert}</span>
        <p data-live>${escapeHtml(s.message)}</p>
        ${dead
          ? `<button class="outline" data-act="see-list">${t.seeYourFeedback}</button>`
          : `<button class="outline" data-act="retry">${t.tryAgain}</button>`}
      </div>`;
  }

  // The inline version, when older data is still worth showing below it.
  function errBannerHtml(message: string): string {
    return `<div class="err"><span data-live>${escapeHtml(message)}</span> <button class="err-retry" data-act="retry">${t.tryAgain}</button></div>`;
  }

  function feedbackRowHtml(it: ItemSummary): string {
    // A dot for news, said first: "New reply. FB-12, In progress…"
    const nw = newsOf(it);
    const news = nw.reply ? t.newReply : nw.status ? t.statusUpdate : "";
    const bottom = [it.merged ? t.combined : "", it.reply_count > 1 ? t.replies(it.reply_count - 1) : ""]
      .filter(Boolean).join(" · ");
    // Title first, whole; where it stands and when under it, so the title
    // gets the full width. The open thread is marked in the two-pane list.
    const current = view.kind === "thread" && view.shortId === it.short_id && isTwo();
    return `
      <button class="item-row" data-act="open-thread" data-short="${escapeHtml(it.short_id)}"${current ? ` aria-current="true"` : ""}>
        <div class="title">${news ? `<span class="news-dot" aria-hidden="true"></span><span class="sr-only">${news}.</span>` : ""}${escapeHtml(it.title)}</div>
        <div class="top">
          ${statusPillHtml(it.status)}
          ${timeHtml(it.updated_at, "age")}
          ${bottom ? `<span class="age">· ${bottom}</span>` : ""}
        </div>
      </button>`;
  }

  // A public roadmap initiative, on the Roadmap tab and in search results:
  // Vote until it ships (then when it shipped). The tab's Now/Next/Later
  // headings say where it stands; search results say it on the card.
  function roadmapCardHtml(e: RoadmapEntry, withStatus = false): string {
    const shipped = e.lane === "shipped";
    return `
      <div class="rm-card">
        <div class="rm-card-top">
          <span class="rm-name">${escapeHtml(e.name)}</span>
          ${shipped ? "" : `<button class="rm-follow${e.following ? " on" : ""}" title="${escapeHtml(t.voteHint)}" aria-pressed="${e.following ? "true" : "false"}" data-act="follow" data-id="${escapeHtml(e.id)}" data-following="${e.following ? "1" : "0"}">${e.following ? t.following : t.follow}</button>`}
        </div>
        ${e.description ? `<p class="rm-desc">${escapeHtml(e.description)}</p>` : ""}
        ${withStatus || (shipped && e.shipped_at) ? `<div class="rm-meta">${withStatus ? statusPillHtml(INITIATIVE_STATUS[e.status] ?? "open") : ""}${shipped && e.shipped_at ? timeHtml(e.shipped_at, "rm-when") : ""}</div>` : ""}
      </div>`;
  }

  // "Is this planned?": open roadmap initiatives that share a real word with
  // the title being typed, so a customer can vote on one before filing it
  // again. Up to two, best first. Shipped ones are left out (nothing to vote).
  // ponytail: word overlap, not AI; swap for embeddings if matches feel thin.
  // Nothing when the roadmap itself is open beside the form.
  function plannedHtml(title: string): string {
    if (isTwo() && side === "roadmap") return "";
    const words = new Set(title.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length >= 4));
    if (!words.size) return "";
    const hits = ([] as RoadmapEntry[]).concat(...LANES.filter(k => k !== "shipped").map(laneOf))
      .map(e => {
        const name = e.name.toLowerCase().split(/[^\p{L}\p{N}]+/u);
        const desc = (e.description ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u);
        const s = name.filter(w => words.has(w)).length * 2 + new Set(desc.filter(w => words.has(w))).size;
        return { e, s };
      })
      .filter(x => x.s >= 2)
      .sort((a, b) => b.s - a.s)
      .slice(0, 2);
    if (!hits.length) return "";
    return `<div class="results-section">
      <div class="results-head">${t.alreadyPlanned}</div>
      ${followMsg ? `<div class="err" data-live>${escapeHtml(followMsg)}</div>` : ""}
      <div class="rm-results">${hits.map(x => roadmapCardHtml(x.e)).join("")}</div>
    </div>`;
  }

  // Inner HTML for the live-search results container. Empty query → the full
  // list; otherwise fuzzy-ranked feedback plus any matching public roadmap
  // initiatives. Reads searchQuery/items/roadmap from closure state so the
  // input handler can re-render just this container (preserving input focus).
  function buildResultsHtml(): string {
    const list = items ?? [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return `<div class="items-list">${list.map(feedbackRowHtml).join("")}</div>`;

    const matched = list
      .map(it => ({ it, s: scoreItem(q, it) }))
      .filter(x => x.s >= 0)
      .sort((a, b) => b.s - a.s);

    const rmEntries = ([] as RoadmapEntry[]).concat(...LANES.map(laneOf));
    const rmMatched = rmEntries
      .map(e => ({ e, s: scoreRoadmap(q, e) }))
      .filter(x => x.s >= 0)
      .sort((a, b) => b.s - a.s);

    if (matched.length === 0 && rmMatched.length === 0) {
      return `<div class="empty"><p>${t.noMatches(escapeHtml(searchQuery.trim()))}</p></div>`;
    }

    let html = "";
    if (matched.length) html += `<div class="items-list">${matched.map(x => feedbackRowHtml(x.it)).join("")}</div>`;
    if (rmMatched.length) {
      html += `<div class="results-section">
        <div class="results-head">${t.fromRoadmap}</div>
        ${followMsg ? `<div class="err" data-live>${escapeHtml(followMsg)}</div>` : ""}
        <div class="rm-results">${rmMatched.map(x => roadmapCardHtml(x.e, true)).join("")}</div>
      </div>`;
    }
    return html;
  }

  function renderList() {
    let bodyHtml = "";
    if (!items) {
      // Never loaded: on its way, or a failure (not an empty inbox).
      bodyHtml = listState.kind === "error" ? errorStateHtml(listState)
        : `<div class="skeleton">${`<div class="skel row"></div>`.repeat(4)}</div>`;
    } else {
      if (listState.kind === "error") bodyHtml += errBannerHtml(listState.message);
      // A handful of requests needs no search.
      if (items.length > 5 || searchQuery) bodyHtml += `
        <input class="field search-input" data-act="search" type="text" placeholder="${t.searchFeedback}…" aria-label="${t.searchFeedback}" />`;
      bodyHtml += `
        <div class="results" data-results>${buildResultsHtml()}</div>`;
    }

    root.innerHTML = `
      ${header(sideTitle(t.yourFeedback))}
      <div class="body">${tabbed("list", bodyHtml)}</div>
      ${view.kind === "compose" ? "" : `<div class="foot">
        <button class="primary wide" data-act="new">${ICONS.plus}<span>${t.shareFeedback}</span></button>
      </div>`}`;

    // A full re-render (roadmap arrival, follow toggle) rebuilds the input:
    // set its value via property (no HTML-escaping pitfalls); render() puts
    // focus and caret back if it had them. Keystroke updates take the partial
    // path in the input handler and never reach here.
    const searchEl = panel.querySelector<HTMLInputElement>('input[data-act="search"]');
    if (searchEl) searchEl.value = searchQuery;
  }

  // Settings, for account admins: teammates who opened Feedback (once there
  // are any besides them), to change a role or remove someone.
  function membersHtml(): string {
    const rows = me!.members.map(m => {
      const self = m.id === me!.user.id;
      const controls = self ? `<span class="role-pill">${t.roleAdmin}</span>`
        : askRemove === m.id ? askRemoveHtml(m.id, m.name, "member-remove") : `<div class="member-actions">
             <button class="member-role" data-act="member-role" data-id="${escapeHtml(m.id)}" data-next="${m.role === "admin" ? "member" : "admin"}" title="${t.changeRole}">${m.role === "admin" ? t.roleAdmin : t.roleMember}</button>
             <button class="member-remove" data-act="remove-ask" data-id="${escapeHtml(m.id)}" aria-label="${escapeHtml(t.removeName(m.name))}">${ICONS.trash}</button>
           </div>`;
      return `<div class="member-row">
        <span class="member-avatar">${escapeHtml(m.initials)}</span>
        <div class="member-meta">
          <span class="member-name">${escapeHtml(m.name)}${self ? ` <span class="member-you">${t.you}</span>` : ""}</span>
          <span class="member-email">${escapeHtml(m.email)}</span>
        </div>
        ${controls}
      </div>`;
    }).join("");
    return `${memberMsg ? `<div class="err" data-live>${escapeHtml(memberMsg)}</div>` : ""}
        <div class="members">${rows}</div>`;
  }

  // A removal asks once, in place: Cancel (focused first) or Remove.
  function askRemoveHtml(id: string, what: string, act: string): string {
    return `
      <div class="member-actions" role="group" aria-label="${escapeHtml(t.removeAsk(what))}">
        <button class="member-role" data-act="ask-cancel" data-id="${escapeHtml(id)}">${t.cancel}</button>
        <button class="member-role danger" data-act="${act}" data-id="${escapeHtml(id)}">${t.remove}</button>
      </div>`;
  }

  // The account's own Slack or Teams channel. A connected one shows masked,
  // with Remove; one that isn't takes a URL, and Save shows once there is one.
  function channelsHtml(): string {
    const row = (p: "slack" | "teams", c: { connected: boolean; masked_url: string | null }) => c.connected ? `
      <div class="channel-row">
        <span class="channel-name">${CHANNEL_LABEL[p]}</span>
        <span class="channel-url">${escapeHtml(c.masked_url ?? t.connected)}</span>
        ${askRemove === p ? askRemoveHtml(p, t.channel(CHANNEL_LABEL[p]), "channel-remove")
          : `<button class="member-role" data-act="remove-ask" data-id="${p}" aria-label="${t.removeName(t.channel(CHANNEL_LABEL[p]))}">${t.remove}</button>`}
      </div>`
      : `<input class="field" data-act="${p}-webhook" aria-label="${t.webhookUrl(CHANNEL_LABEL[p])}" placeholder="${t.webhookUrl(CHANNEL_LABEL[p])}" />`;
    let rows = channelsState.kind === "error" ? errBannerHtml(channelsState.message) : "";
    if (channels) {
      rows += row("slack", channels.slack) + row("teams", channels.teams);
      if (!channels.slack.connected || !channels.teams.connected) rows += `<button class="primary" data-act="save-channels">${t.saveChannel}</button>`;
    } else if (channelsState.kind !== "error") {
      rows += `<div class="skel row"></div>`;
    }
    return `<div class="channels">
        ${channelMsg ? `<div class="set-sub" data-live>${escapeHtml(channelMsg)}</div>` : ""}
        ${rows}
      </div>`;
  }

  function emailsHtml(): string {
    const n: NotifPrefs = me?.notifications ?? { replies: true, status: true, roadmap: true, unsubscribed_all: false };
    const paused = n.unsubscribed_all;
    const row = (id: string, label: string, on: boolean, act: string, off = false) => `
      <div class="set-row${off ? " disabled" : ""}">
        <span class="set-label" id="crumb-${id}">${label}</span>
        <button class="sw${on ? " on" : ""}" role="switch" aria-checked="${on}" aria-labelledby="crumb-${id}" ${act}${off ? " disabled" : ""}></button>
      </div>`;
    const toggleRow = (key: "replies" | "status" | "roadmap", label: string) =>
      row(key, label, n[key] && !paused, `data-act="notif-toggle" data-key="${key}"`, paused);
    return `<div>
        ${toggleRow("replies", t.notifReplies)}
        ${toggleRow("status", t.notifStatus)}
        ${me?.has_roadmap ? toggleRow("roadmap", t.notifRoadmap) : ""}
        ${row("pause", t.pauseAll, paused, 'data-act="notif-pause"')}
      </div>`;
  }

  // The settings there are, by name; each opens on its own.
  function renderSettings() {
    root.innerHTML = `
      ${header(t.settings, true)}
      <div class="body"><div class="menu">${settingParts().map(p => `
        <button class="menu-row" data-act="open-setting" data-part="${p}"${view.kind === "setting" && view.part === p ? ` aria-current="true"` : ""}><span>${settingName(p)}</span>${ICONS.back}</button>`).join("")}</div></div>`;
  }

  function renderSetting(p: SettingPart) {
    root.innerHTML = `
      ${header(settingName(p), true)}
      <div class="body">${p === "email" ? emailsHtml() : p === "channels" ? channelsHtml() : membersHtml()}</div>`;
    // Typed URLs survive the rebuild (set via property, like compose's fields).
    for (const p of ["slack", "teams"] as const) {
      const el = panel.querySelector<HTMLInputElement>(`input[data-act="${p}-webhook"]`);
      if (el) el.value = channelDraft[p];
    }
  }

  function renderRoadmap() {
    const isLoading = roadmapState.kind === "loading" && roadmap === null;
    let bodyHtml = "";

    if (isLoading) {
      bodyHtml += `<div class="skeleton"><div class="skel row"></div><div class="skel row"></div></div>`;
    } else if (roadmapState.kind === "error" && !roadmap) {
      bodyHtml += errorStateHtml(roadmapState);
    } else if (roadmap) {
      if (followMsg) bodyHtml += `<div class="err" data-live>${escapeHtml(followMsg)}</div>`;
      const total = LANES.reduce((n, k) => n + laneOf(k).length, 0);
      if (total === 0) {
        bodyHtml += `
          <div class="empty">
            <span class="icon">${ICONS.idea}</span>
            <h2>${t.roadmapEmpty}</h2>
          </div>`;
      } else {
        // Recently shipped is the last lane: the newest few, newest first.
        bodyHtml += `<div class="rm-board">` + LANES.map(key => {
          const entries = laneOf(key);
          if (entries.length === 0) return "";
          return `
            <div class="rm-col">
              <div class="rm-col-head">${t.columns[key]}</div>
              ${entries.map(e => roadmapCardHtml(e)).join("")}
            </div>`;
        }).join("") + `</div>`;
      }
    }

    root.innerHTML = `
      ${header(sideTitle(t.roadmap))}
      <div class="body">${tabbed("roadmap", bodyHtml)}</div>`;
  }

  // What's new: the team's published changelog, newest first, as plain text.
  // Entries since the customer last looked keep a dot until they leave.
  function renderNews() {
    const seenAt = newsSeenAt();
    const entries = (news ?? []).map(e => `
      <article class="news-entry">
        <div class="news-top">
          ${newsUnseen(e, seenAt) ? `<span class="news-dot" aria-hidden="true"></span><span class="sr-only">${t.newEntry}.</span>` : ""}
          ${e.published_at ? timeHtml(e.published_at, "news-when") : ""}
        </div>
        <h2 class="news-title">${escapeHtml(e.title)}</h2>
        ${e.body.trim() ? `<p class="news-body">${escapeHtml(e.body.trim())}</p>` : ""}
        ${newsMetaHtml(e)}
      </article>`).join("");
    root.innerHTML = `
      ${header(sideTitle(t.whatsNew))}
      <div class="body">${tabbed("news", `<div class="news-list">${entries}</div>`)}</div>`;
  }

  // Files waiting to go out with the next send, and why the last one didn't.
  function pendingHtml(): string {
    return `${attachmentError ? `<div class="err" data-live>${escapeHtml(attachmentError)}</div>` : ""}
      ${pendingAttachments.length ? `<div class="pending-attachments">${pendingAttachments.map(a => `
        <span class="pending-attachment">
          ${ICONS.attach}
          <span class="filename">${escapeHtml(a.filename)}</span>
          <span class="size">${humanBytes(a.size_bytes)}</span>
          <button data-act="remove-attachment" data-id="${escapeHtml(a.id)}" aria-label="${escapeHtml(t.removeName(a.filename))}">${ICONS.x}</button>
        </span>`).join("")}</div>` : ""}`;
  }

  function renderCompose(v: Extract<View, { kind: "compose" }>) {
    const submitting = submitState.kind === "loading";
    const err = submitState.kind === "error" ? submitState.message : "";
    // aria-disabled, not disabled, so focus stays put while a file uploads or
    // the request sends (submitNew ignores a click until then).
    const busy = uploadingAttachment ? ` aria-disabled="true"` : "";
    const recordHtml = me?.workspace.session_record_enabled && !config.recordOff ? `
        <div class="record">
          <label>
            <span id="crumb-record">${t.recordConsent}</span>
            <button type="button" class="sw${hasRecordConsent() ? " on" : ""}" role="switch" aria-checked="${hasRecordConsent()}" aria-labelledby="crumb-record" data-act="record-consent"></button>
          </label>
          <details>
            <summary>${t.recordWhat}</summary>
            <p>${config.recordNetworkBodies ? t.recordBodies : t.recordNoBodies} ${t.recordWindow} ${t.recordMasking}</p>
          </details>
        </div>` : "";
    const talking = voice.kind !== "idle";
    // Nothing chosen yet when only the recording knows what it is.
    const pick = !voiceNote || voiceFilled || typed;
    const form = `
        ${voiceHtml()}
        <div class="types" role="group" aria-label="${t.type}">
          ${TYPES.map(k => `
            <button class="type-btn" data-act="type" data-type="${k}" aria-pressed="${pick && v.type === k}">
              ${ICONS[k]}
              <span>${t.types[k]}</span>
            </button>`).join("")}
        </div>
        <input class="field" data-act="title" maxlength="${MAX_LEN.title}" aria-label="${t.title}" placeholder="${t.title}" />
        <div data-planned>${plannedHtml(v.title)}</div>
        <textarea class="field details" data-act="body" maxlength="${MAX_LEN.body}" aria-label="${t.details}" placeholder="${t.details}"></textarea>
        ${pendingHtml()}
        ${recordHtml}
        ${config.captureLogs && me && !me.workspace.logs_off ? `<p class="logs-sent">${t.logsSent}</p>` : ""}
        ${err ? `<div class="err" data-live>${escapeHtml(err)}</div>` : ""}`;
    root.innerHTML = `
      ${landing() ? header(sideTitle(t.shareFeedback)) : header(t.shareFeedback, true)}
      <div class="body">${landing() ? tabbed("list", form) : form}</div>
      <div class="foot">
        <div class="row">
          <button class="ghost" data-act="pick-attachment" aria-label="${t.attachFile}" title="${t.attachFile}"${busy}>${ICONS.attach}</button>
          ${canCapture ? `<button class="ghost" data-act="capture" aria-label="${t.capture}" title="${t.capture}"${busy}>${ICONS.screen}</button>` : ""}
          <span class="meta">${uploadingAttachment ? t.uploading : ""}</span>
          <button class="primary" data-act="submit"${submitting || uploadingAttachment || talking ? ` aria-disabled="true"` : ""}>
            ${ICONS.send}<span>${submitting ? t.sending : t.send}</span>
          </button>
        </div>
      </div>`;

    // restore typed values
    const titleEl = panel.querySelector<HTMLInputElement>('input[data-act="title"]');
    const bodyEl = panel.querySelector<HTMLTextAreaElement>('textarea[data-act="body"]');
    if (titleEl) titleEl.value = v.title;
    if (bodyEl)  bodyEl.value  = v.body;
    // Room to read what Crumb wrote before they send it.
    if (bodyEl && voiceFilled) bodyEl.style.flex = `0 0 ${Math.min(bodyEl.scrollHeight + 2, 340)}px`;
  }

  function renderThread(v: Extract<View, { kind: "thread" }>) {
    let body = "";

    if (threadState.kind === "error") {
      body = errorStateHtml(threadState);
    } else if (threadState.kind === "loading" || thread === null || thread.item.short_id !== v.shortId) {
      body = `<div class="skeleton"><div class="skel row"></div><div class="skel row" style="height:96px"></div><div class="skel row" style="height:64px"></div></div>`;
    } else {
      const msgList = thread.messages.map(m => {
        // Signed link: a new tab sends no credentials, so the bare path 403s.
        const atts = (m.attachments ?? []).map(a => `
          <a class="attachment" data-act="attachment" data-id="${escapeHtml(a.id)}" href="${escapeHtml(new URL(a.url ?? `/api/v1/uploads/${a.id}`, config.apiBase).href)}" target="_blank" rel="noreferrer">
            ${ICONS.attach}
            <span class="filename">${escapeHtml(a.filename)}</span>
            <span class="size">${humanBytes(a.size_bytes)}</span>
          </a>`).join("");
        return `
          <div class="msg ${m.kind === "vendor" ? "vendor" : ""}">
            <div class="meta">
              <span class="avatar">${escapeHtml(m.author_initials)}</span>
              <span>${escapeHtml(m.author_name)}</span>
              ${timeHtml(m.created_at, "when")}
            </div>
            ${m.body ? `<p>${escapeHtml(m.body)}</p>` : ""}
            ${atts ? `<div class="attachments">${atts}</div>` : ""}
          </div>`;
      });

      // Replies come by email too when this deployment sends it and they
      // haven't muted it.
      const prefs = me?.notifications;
      const byEmail = !!(me?.email_enabled && prefs?.replies && !prefs.unsubscribed_all);

      // Merged into another request: it reads with that one's status.
      const merged = !!thread.item.merged;

      // Status timeline — visible in the expanded side rail, hidden when collapsed.
      const eventsHtml = thread.events.map(e => {
        const isInitial = e.from_status === null;
        const label = isInitial ? t.submitted
          : merged && e.to_status === "duplicate" ? t.combined // its own move: what it was
          : (t.statuses[e.to_status as Status] ?? e.to_status);
        const reasonHtml = e.reason
          ? `<div class="event-reason">${escapeHtml(e.reason)}</div>`
          : "";
        return `<div class="event">
          <span class="event-dot status-dot ${e.to_status}"></span>
          <span class="event-label">${escapeHtml(label)}</span>
          ${timeHtml(e.at, "event-age")}
          ${reasonHtml}
        </div>`;
      }).join("");

      // The conversation with each status move in line, by time ("Moved to
      // In progress"), so it reads like a thread at any width. Expanded, the
      // side rail shows the history instead and these hide (CSS).
      const reason = statusReason(thread.item);
      const lines: Array<{ at: number; html: string }> = thread.messages.map((m, k) => ({ at: Date.parse(m.created_at), html: msgList[k]! }));
      for (const e of thread.events) {
        if (e.from_status === null) continue; // "Submitted" is the first message
        const label = merged && e.to_status === "duplicate" ? t.combined : (t.statuses[e.to_status as Status] ?? e.to_status);
        lines.push({ at: Date.parse(e.at), html: `<div class="event-inline">${escapeHtml(t.movedTo(label))} · ${timeHtml(e.at, "event-age")}${e.reason && e.reason !== reason ? `<span class="event-reason">${escapeHtml(e.reason)}</span>` : ""}</div>` });
      }
      const msgs = lines.sort((a, b) => a.at - b.at).map(l => l.html).join("");

      // Close-the-loop affordance — shown only while the request is still open.
      // Two-tap: "Close this request" reveals a confirm so a stray tap can't
      // resolve it. Hidden once the loop is closed (vendor outcome or resolved),
      // and on a merged request: it follows the one it joined, and the close
      // endpoint answers already_closed for it. One they just sent, or one a
      // fix is on its way for, has nothing to close yet.
      const fixing = !!thread.item.fix_step;
      const fresh = justSent === v.shortId && !fixing && !thread.messages.some(m => m.kind === "vendor");
      const canClose = !fresh && !fixing && !merged && !CLOSED_STATUSES.has(thread.item.status);
      const closing = closeState.kind === "loading";
      const closeErr = closeState.kind === "error" ? closeState.message : "";
      const closeHtml = canClose ? `
        <div class="rail-close">
          ${closeErr ? `<div class="err" data-live>${escapeHtml(closeErr)}</div>` : ""}
          ${closeConfirm ? `
            <div class="row" role="group" aria-label="${t.closeThis}">
              <button class="outline" data-act="close-request-cancel" ${closing ? "disabled" : ""}>${t.cancel}</button>
              <button class="primary" data-act="close-request" ${closing ? "disabled" : ""}>${closing ? t.closing : t.closeRequest}</button>
            </div>
          ` : `
            <button class="outline rail-close-btn" data-act="close-request-ask" ${closing ? "disabled" : ""}>
              ${ICONS.check}<span>${closing ? t.closing : t.closeThis}</span>
            </button>
          `}
        </div>
      ` : "";

      // Where it stands, why and since when, in plain words, without opening
      // the rail: "Won't ship. Not in v2: the upkeep outweighs the use. 3 days ago"
      const since = thread.item.status_changed_at;
      body = `
        <div class="thread-grid">
          <div class="thread-messages">
            ${fixing || reason ? "" : `<div class="thread-meta">${statusPillHtml(thread.item.status)}</div>`}
            ${fixStepsHtml(thread.item.fix_step)}
            ${reason ? `<p class="status-note"><strong>${t.statuses[thread.item.status]}.</strong> ${escapeHtml(reason)}${since ? ` ${timeHtml(since, "event-age")}` : ""}</p>` : ""}
            ${msgs || `<p class="lede">${t.noMessages}</p>`}
            ${fresh ? `<p class="event-inline sent">${t.willReply(escapeHtml(me?.workspace.name ?? ""), byEmail)}</p>` : ""}
            ${closeHtml}
          </div>
          <aside class="status-rail">
            <div class="rail-heading">${t.statusHeading}</div>
            ${eventsHtml || `<p class="lede" style="margin:0">${t.noHistory}</p>`}
          </aside>
        </div>
      `;
    }

    const submitting = submitState.kind === "loading";
    const submitErr = submitState.kind === "error" ? submitState.message : "";
    // aria-disabled, not disabled, so focus stays put while busy (the handlers
    // ignore a click until then).
    const busy = uploadingAttachment ? ` aria-disabled="true"` : "";
    // Prefer the loaded thread title; fall back to the list-row title we
    // already have in memory (so the header doesn't flash "FB-N" while
    // /thread is fetching); last resort is the shortId.
    const listRowTitle = items?.find(it => it.short_id === v.shortId)?.title;
    const headerTitle = thread?.item.title ?? listRowTitle ?? v.shortId;
    // No reply box under a thread that didn't load (it may not be theirs).
    root.innerHTML = `
      ${header(headerTitle, true, true)}
      <div class="body">${body}</div>
      ${threadState.kind === "error" ? "" : `<div class="foot">
        ${submitErr ? `<div class="err" data-live>${escapeHtml(submitErr)}</div>` : ""}
        ${pendingHtml()}
        <div class="row reply-row">
          <button class="ghost" data-act="pick-attachment" aria-label="${t.attachFile}"${busy}>
            ${ICONS.attach}
          </button>
          <textarea class="field reply-box" data-act="reply" rows="1" maxlength="${MAX_LEN.reply}" aria-label="${t.yourReply}" placeholder="${uploadingAttachment ? t.uploading : t.replyHint}"></textarea>
          <button class="primary" data-act="send-reply" ${submitting ? `aria-label="${t.sending}"` : ""}${submitting || uploadingAttachment ? ` aria-disabled="true"` : ""}>
            ${ICONS.send}<span>${submitting ? "…" : t.send}</span>
          </button>
        </div>
      </div>`}`;
    // Focus lands here once, when the thread opens (setView); render() keeps
    // it wherever the customer moved it after that.
    const replyEl = panel.querySelector<HTMLTextAreaElement>('textarea[data-act="reply"]');
    if (replyEl) {
      replyEl.value = v.reply;
      autoGrow(replyEl);
    }
  }

  // ── event delegation ───────────────────────────────────
  panel.addEventListener("click", (e) => {
    const target = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
    if (!target) return;
    const act = target.dataset.act;

    if (act === "close") { searchQuery = ""; closeApi(); return; }
    if (act === "toggle-expand") { expanded = !expanded; render(); return; }
    // A file link is signed for an hour; past that its new tab would 403. Fetch
    // fresh links in place instead, and the next click opens the file.
    if (act === "attachment") {
      if (view.kind === "thread" && linkExpired((target as HTMLAnchorElement).href)) {
        e.preventDefault();
        say(t.linkRefreshed);
        void fetchThread(view.shortId, true);
      }
      return;
    }
    if (act === "back") {
      submitState = { kind: "idle" };
      memberMsg = null;
      expanded = false;
      // A detail goes back to its menu, onto the control that opened it, so a
      // keyboard keeps its place. Settings itself goes back to the list.
      const menu = view.kind === "settings" || (isTwo() && target.closest(".pane-side"));
      const from = view.kind === "thread" ? `[data-short="${CSS.escape(view.shortId)}"]`
        : view.kind === "setting" ? (side === "settings" ? `[data-part="${view.part}"]` : '[data-act="open-settings"]')
        : view.kind === "compose" ? '[data-act="new"]' : '[data-act="open-settings"]';
      setView({ kind: menu ? "list" : side } as View, menu ? '[data-act="open-settings"]' : from);
      return;
    }
    if (act === "tab") {
      const to = target.dataset.tab as Side;
      if (isTwo()) showSide(to);
      else setView({ kind: to } as View);
      return;
    }
    if (act === "open-settings") {
      memberMsg = channelMsg = null;
      // Only one thing to set: straight to it.
      const parts = settingParts();
      setView(parts.length > 1 ? { kind: "settings" } : { kind: "setting", part: parts[0]! });
      return;
    }
    if (act === "open-setting") {
      const part = target.dataset.part as SettingPart;
      memberMsg = channelMsg = null;
      setView({ kind: "setting", part });
      if (part === "channels" && !channels && channelsState.kind !== "loading") void fetchChannels();
      return;
    }
    if (act === "notif-toggle") {
      const key = target.dataset.key;
      if ((key === "replies" || key === "status" || key === "roadmap") && me?.notifications && !me.notifications.unsubscribed_all) {
        saveNotif({ [key]: !me.notifications[key] } as Partial<NotifPrefs>);
      }
      return;
    }
    if (act === "notif-pause") {
      saveNotif({ unsubscribed_all: !(me?.notifications?.unsubscribed_all ?? false) });
      return;
    }
    if (act === "member-role") {
      const id = target.dataset.id;
      const next = target.dataset.next;
      if (id && (next === "admin" || next === "member")) setMemberRole(id, next);
      return;
    }
    // Removing a teammate or a channel asks first, in place; focus goes to
    // Cancel, and Cancel hands it back to the button that asked.
    if (act === "remove-ask") {
      askRemove = target.dataset.id ?? null;
      moveFocus = '[data-act="ask-cancel"]';
      render();
      return;
    }
    if (act === "ask-cancel") {
      moveFocus = `[data-act="remove-ask"][data-id="${CSS.escape(askRemove ?? "")}"]`;
      askRemove = null;
      render();
      return;
    }
    if (act === "member-remove" || act === "channel-remove") {
      const id = target.dataset.id;
      // The row goes, and focus with it: on to the next row's Remove, else the
      // first control left (focusView).
      const removes = Array.from(target.closest(".members, .channels")?.querySelectorAll<HTMLElement>(`[data-act="remove-ask"], [data-act="${act}"]`) ?? []);
      const next = removes.slice(removes.indexOf(target) + 1).find(el => el.dataset.act === "remove-ask");
      moveFocus = next ? `[data-act="remove-ask"][data-id="${CSS.escape(next.dataset.id ?? "")}"]`
        : true;
      askRemove = null;
      if (act === "member-remove" && id) removeMember(id);
      if (act === "channel-remove" && (id === "slack" || id === "teams")) void removeChannel(id);
      return;
    }
    if (act === "save-channels") { void saveChannels(); return; }
    if (act === "retry") {
      if (view.kind === "thread") fetchThread(view.shortId);
      else if (view.kind === "roadmap") fetchRoadmap();
      else if (target.closest(".channels")) void fetchChannels();
      else if (menuOf(view) === "roadmap") fetchRoadmap();
      else fetchList();
      return;
    }
    if (act === "follow") {
      const id = target.dataset.id;
      if (id) toggleFollow(id, target.dataset.following !== "1");
      return;
    }
    if (act === "new") {
      submitState = { kind: "idle" };
      setView(composeView());
      return;
    }
    if (act === "see-list") {
      setView({ kind: "list" });
      return;
    }
    if (act === "open-thread") {
      const sid = target.dataset.short;
      if (sid) openThread(sid);
      return;
    }
    if (act === "type" && view.kind === "compose") {
      const t = target.dataset.type as ItemType | undefined;
      submitState = { kind: "idle" };
      if (t) {
        typed = true;
        const { title, body } = view;
        editDrafts(d => { d.compose = { type: t, title, body }; });
        view = { ...view, type: t }; // same view: focus stays on the picked type
        render();
      }
      return;
    }
    if (act === "record-consent") {
      // On: the recorder sends the minutes it kept and records on (the
      // session_token links to whatever they submit). Off: it stops and
      // drops what it hadn't sent; on again starts a fresh session.
      const on = !hasRecordConsent();
      writeRecordChoice(userKey(), on, config.recordNetworkBodies);
      // Show what was kept: with sessionStorage blocked, it stays off.
      target.classList.toggle("on", hasRecordConsent());
      target.setAttribute("aria-checked", String(hasRecordConsent()));
      if (on) loadRecorder(config.apiBase, syncRecorder);
      else { try { window.__crumbRecord__?.stop(); } catch { /* ignore */ } }
      return;
    }
    if (act === "submit" && view.kind === "compose") {
      submitNew(view);
      return;
    }
    if (act === "send-reply" && view.kind === "thread") {
      submitReply(view);
      return;
    }
    if (act === "close-request-ask" && view.kind === "thread") {
      closeConfirm = true;
      closeState = { kind: "idle" };
      moveFocus = '[data-act="close-request-cancel"]'; // the safe choice
      render();
      return;
    }
    if (act === "close-request-cancel") {
      closeConfirm = false;
      moveFocus = '[data-act="close-request-ask"]';
      render();
      return;
    }
    if (act === "close-request" && view.kind === "thread") {
      closeRequest(view);
      return;
    }
    if (act === "voice") { void recordVoice(); return; }
    if (act === "voice-done") { void finishVoice(); return; }
    if (act === "voice-cancel" || act === "voice-remove") {
      dropVoice();
      moveFocus = '[data-act="voice"]';
      render();
      return;
    }
    if (act === "pick-attachment") {
      pickAndUploadAttachment();
      return;
    }
    if (act === "capture") {
      void captureScreenshot();
      return;
    }
    if (act === "remove-attachment") {
      const id = target.closest("[data-id]")?.getAttribute("data-id");
      if (id) removePendingAttachment(id);
      return;
    }
  });

  panel.addEventListener("input", (e) => {
    const target = e.target as HTMLElement;
    const act = (target as HTMLInputElement | HTMLTextAreaElement).dataset?.act;
    if (!act) return;
    if (act === "search") {
      searchQuery = (target as HTMLInputElement).value;
      // Pull the roadmap in lazily the first time someone searches, so its
      // initiatives can join the results (only if this workspace has one).
      if (searchQuery.trim() && roadmap === null && me?.has_roadmap) fetchRoadmap();
      // Re-render only the results container so the input keeps focus + caret.
      const box = panel.querySelector("[data-results]");
      if (box) box.innerHTML = buildResultsHtml();
      return;
    }
    if (view.kind === "compose") {
      if (act === "title") {
        view = { ...view, title: (target as HTMLInputElement).value };
        // Load the roadmap once, the first time a title is typed.
        if (roadmap === null && roadmapState.kind === "idle" && me?.has_roadmap) fetchRoadmap();
        const box = panel.querySelector("[data-planned]");
        if (box) box.innerHTML = plannedHtml(view.title);
      }
      if (act === "body")  { view = { ...view, body:  (target as HTMLTextAreaElement).value }; }
      submitState = { kind: "idle" };
      const { type, title, body } = view;
      editDrafts(d => { d.compose = { type, title, body }; });
    } else if (view.kind === "thread" && act === "reply") {
      const reply = (target as HTMLTextAreaElement).value;
      const sid = view.shortId;
      view = { ...view, reply };
      autoGrow(target as HTMLTextAreaElement);
      editDrafts(d => { d.replies = { ...d.replies, [sid]: reply }; });
    } else if (act === "slack-webhook" || act === "teams-webhook") {
      channelDraft[act === "slack-webhook" ? "slack" : "teams"] = (target as HTMLInputElement).value;
    }
  });

  panel.addEventListener("keydown", (e) => {
    const t = e.target as HTMLElement;
    if (t.getAttribute("role") === "tab") {
      const tabs = Array.from(panel.querySelectorAll<HTMLElement>('[role="tab"]'));
      const to = tabs[tabStep(e.key, tabs.indexOf(t), tabs.length)];
      // Selection follows focus: the click switches views, and render()
      // focuses the newly selected tab.
      if (to) { e.preventDefault(); to.click(); }
      return;
    }
    if (!isSendShortcut(e)) return;
    const act = (e.target as HTMLElement).dataset?.act;
    if (view.kind === "thread" && act === "reply") { e.preventDefault(); submitReply(view); }
    else if (view.kind === "compose" && (act === "title" || act === "body")) { e.preventDefault(); submitNew(view); }
  });

  scrim.addEventListener("click", () => {
    if (expanded) { expanded = false; render(); }
  });

  launcher.addEventListener("click", () => { if (open) closeApi(); else openApi(); });
  peek.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-peek]");
    if (!b) return;
    peekDismissed = peekShown;
    if (b.dataset.peek === "open" && peek.dataset.short) openApi(peek.dataset.short);
    else render();
  });

  // First paint must NOT wait on the /me round-trip (which can be 1–3s on a
  // cold serverless function or dev compile). We reveal the launcher
  // immediately using branding cached from a previous visit — or right-edge
  // defaults on the very first ever load — then refresh colors/edge in
  // place when /me resolves and cache it for next time.
  const cachedBrand = readCachedBrand();
  settleLauncher({
    dot: cachedBrand?.accent ?? null,
    bg: cachedBrand?.launcher_bg ?? null,
    edge: cachedBrand?.launcher_edge ?? null,
    visibility: cachedBrand?.launcher_visibility ?? null,
    offsetY: cachedBrand?.launcher_offset_y ?? null,
  });

  // Load (or, after identify(), reload in place) what the launcher and the
  // open view need. The list loads before the panel is ever opened so the
  // launcher can surface replies that arrived while the customer was away;
  // a failure there stays quiet until they open the panel.
  function boot() {
    void fetchMe();
    fetchList();
    if (!open) return;
    if (news === null && newsState.kind !== "loading") void fetchNews();
    if (view.kind === "thread" && threadState.kind === "error") fetchThread(view.shortId);
    else if (view.kind === "roadmap" && roadmapState.kind === "error") fetchRoadmap();
  }
  if (identified()) boot();

  // Honor `?crumb_open=FB-N`, the deep link in customer notification emails:
  // pop the panel straight to that thread, once. Held until identify() when
  // nobody's signed in yet, and stripped from the URL so a reload doesn't
  // reopen it (history.state kept for the host's router).
  function maybeAutoOpen() {
    try {
      const url = new URL(location.href);
      const sid = url.searchParams.get("crumb_open");
      if (!sid) return;
      if (identified()) openApi(sid);
      else pendingOpen = sid;
      url.searchParams.delete("crumb_open");
      history.replaceState(history.state, "", url.href);
    } catch {
      /* sandboxed host without history access: ignore */
    }
  }
  maybeAutoOpen();

  document.addEventListener("keydown", (e) => {
    if (!open) return;
    if (e.key === "Tab") trapTab(e);
    else if (e.key === "Escape" && !e.isComposing) {
      // Two-stage: collapse (or slide a detail shut) first, then close. Mirrors the way most modals
      // dismiss a deeper layer before closing the whole thing.
      if (expanded) { expanded = false; render(); }
      else if (isTwo()) panel.querySelector<HTMLElement>('.pane-main [data-act="back"]')?.click();
      else closeApi();
    }
  });

  // Typing in the widget stays in it. Outside the shadow root the key's target
  // reads as the host element, not a text box, so a page's own one-key
  // shortcuts (j, k, ?) would act on it and swallow the letter.
  host.addEventListener("keydown", (e) => {
    const from = e.composedPath()[0] as HTMLElement;
    if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && /^(INPUT|TEXTAREA)$/.test(from.tagName)) e.stopPropagation();
  });

  // Last-chance flush of buffered usage events when the page goes away.
  window.addEventListener("pagehide", () => { try { flushUsage(); } catch { /* ignore */ } });

  // ── public API: replace the queuing stub and drain it ──────
  function openApi(shortId?: string) {
    if (!identified()) return; // nobody signed in: nothing to show yet
    if (!open) {
      // Closing hands focus back to what opened us: the host's own button,
      // else (focus was on our launcher, or nowhere) the launcher.
      const a = document.activeElement;
      opener = a instanceof HTMLElement && a !== document.body && a !== host ? a : null;
      moveFocus = true;
    }
    // Always the menu first, unless they closed it mid-send.
    if (!open && !shortId && submitState.kind !== "loading") { view = { kind: "list" }; side = "list"; }
    open = true;
    peekDismissed = peekShown;
    if (me === null && meState.kind !== "loading") void fetchMe();
    // Refresh on every open so new vendor replies show (unless one's in flight).
    if (listState.kind !== "loading") fetchList();
    // What's new loads once a page (its tab appears with it), not on page load.
    if (news === null && newsState.kind !== "loading") void fetchNews();
    if (shortId) openThread(shortId);
    else render();
  }
  function closeApi() {
    // Only an open panel hands focus back: from inside it, or from <body>
    // where it fell while the panel was up. A host's crumb.close() on a
    // closed panel leaves the customer's focus alone.
    const a = shadow.activeElement;
    const ours = open && (a ? panel.contains(a) : document.activeElement === document.body);
    if (open) leaveMenu(menuOf(view), null);
    open = false;
    // Never listening behind a closed panel.
    if (voice.kind === "recording") dropVoice();
    expanded = false;
    render();
    // Focus that was in the panel goes back to the opener; focus out on the
    // host page (or already on the launcher) stays put.
    if (ours) (opener?.isConnected ? opener : launcher).focus();
  }

  function openThread(sid: string) {
    submitState = { kind: "idle" };
    setView({ kind: "thread", shortId: sid, reply: readDrafts().replies?.[sid] ?? "" });
    fetchThread(sid);
  }

  // Forget the signed-in customer: their data, drafts, unread caches and
  // recording consent. Shared by shutdown() and a user switch in identify().
  function forgetUser() {
    flushUsage(); // their buffered events still go out as them
    usageBuffer = [];
    try { sessionStorage.removeItem(draftKey()); } catch { /* storage blocked */ }
    // Their consent, recording and session can't carry over to whoever signs
    // in next: the recorder drops what it holds and the token goes.
    try { window.__crumbRecord__?.stop(); } catch { /* ignore */ }
    clearRecordChoice();
    clearLogs();
    epoch++;
    me = null; items = null; thread = null; roadmap = null; news = null;
    meState = listState = threadState = roadmapState = newsState = submitState = closeState = { kind: "idle" };
    view = { kind: "list" };
    side = "list";
    justSent = "";
    searchQuery = "";
    closeConfirm = false;
    pendingAttachments = [];
    dropVoice();
    attachFor = "";
    uploadingAttachment = false;
    attachmentError = memberMsg = channelMsg = followMsg = askRemove = null;
    channels = null;
    channelDraft.slack = channelDraft.teams = "";
    channelsState = { kind: "idle" };
    seenCache = statusSeenCache = null;
    panel.innerHTML = ""; // nothing of theirs left in the page, open or closed
    live.textContent = "";
    clearTimeout(liveTimer);
  }

  function identify(opts?: { jwt?: unknown }) {
    const jwt = typeof opts?.jwt === "string" ? opts.jwt.trim() : "";
    if (!jwt) { console.warn("[crumb] identify() needs { jwt } with a signed identity token."); return; }
    if (jwt === config.jwt) return;
    // Someone else (or a token we can't read): nothing of the last customer stays.
    const sub = jwtSub(jwt);
    if (identified() && (!sub || sub !== userKey())) forgetUser();
    config.jwt = jwt;
    config.userEmail = "";
    config.userName = undefined;
    config.accountName = "";
    // A fresh token clears notes that said the old one had expired.
    if (submitState.kind === "error") submitState = { kind: "idle" };
    if (closeState.kind === "error") closeState = { kind: "idle" };
    attachmentError = null;
    settleLauncher({});
    boot();
    if (pendingOpen) { const sid = pendingOpen; pendingOpen = null; openApi(sid); }
  }

  function shutdown() {
    if (identified()) forgetUser();
    config.jwt = undefined;
    config.userEmail = "";
    config.userName = undefined;
    config.accountName = "";
    pendingOpen = null;
    applyVisibility();
    closeApi();
    panel.innerHTML = ""; // and nothing re-rendered on the way out
  }

  const queued = window.crumb?.q ?? [];
  const api: CrumbApi = {
    open: openApi,
    close: closeApi,
    toggle: () => { if (open) closeApi(); else openApi(); },
    track,
    onReady: (cb) => { try { queueMicrotask(() => cb()); } catch { setTimeout(cb, 0); } },
    onUnread: (cb) => {
      unreadListeners.push(cb);
      if (lastUnread >= 0) { try { cb(lastUnread); } catch { /* host cb */ } }
    },
    identify,
    shutdown,
    onTokenExpired: (cb) => {
      expiredListeners.push(cb);
      // Registered after this token already expired: tell them now.
      if (config.jwt && expiredJwt === config.jwt) { try { cb(); } catch { /* host cb */ } }
    },
    // The server caps and checks it; null or "" clears it.
    setContext: (ctx) => {
      const v = ctx?.app_version;
      if (typeof v === "string" || v === null) appVersion = v?.trim() ?? "";
      const pick = (x: unknown): string | undefined => (typeof x === "string" ? x.trim() : x === null ? "" : undefined);
      appChannel = pick(ctx?.channel) ?? appChannel;
      appPlatform = pick(ctx?.platform) ?? appPlatform;
      appDevice = pick(ctx?.device) ?? appDevice;
    },
    __mounted: true,
  };
  window.crumb = api;
  for (const [name, args] of queued) {
    const fn = api[name];
    if (typeof fn === "function") {
      try { (fn as (...a: unknown[]) => void)(...args); } catch { /* host call */ }
    }
  }
  if (!identified()) console.info("[crumb] No signed-in customer yet. The launcher appears after crumb.identify({ jwt }).");

  render();
}

installApiStub();

const cfg = readConfig();
if (cfg) {
  void readOs();
  if (cfg.captureLogs) captureLogs(cfg.apiBase);
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => init(cfg), { once: true });
  } else {
    init(cfg);
  }
}
