"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useTransition } from "@/lib/use-save";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Avatar, Btn, Card, CardHead, Dropdown, Ic, PageHead, Pill, StatusDot, StatusPill, TrailDots, trailProgress,
  CLOSED_STATUSES, REASON_PLACEHOLDER, VENDOR_STATUS_OPTIONS, statusLabel,
} from "@crumb/ui";
import type { Status, VendorStatus } from "@crumb/ui";
import { translateItem, assignItem, updateType, setQueue, changePromise } from "./actions";
import { useToast } from "@/components/toast";
import { PromisePicker } from "@/components/PromisePicker";
import { promiseLabel } from "@/lib/promise";
import { dueText } from "@/lib/reply-due";
import {
  ReplyComposer, useStatusMove, runAction, firstName, sourceLabel, noEmailNote, statusWillEmail, statusEmailees, reasonNote, type ItemNotifyPlan,
} from "@/components/ReplyComposer";
import { useDeleteItems } from "@/components/useDeleteItems";
import { useLeave } from "@/components/fresh";
import { autoNotifiesSubmitter } from "@/lib/feedback/source";
import { formatArr } from "@/lib/priority";
import { needsOwner, needsReason, REASON_PLANNED } from "@/lib/workflow";
import { InitiativePanel, type ThreadInitiativeOption } from "./InitiativePanel";
import { AreaPanel, type AreaPanelData } from "./AreaPanel";
import { CustomFieldsCard } from "@/components/CustomFieldsCard";
import type { FieldDef } from "@/lib/custom-fields";
import type { CustomValues, PageLog } from "@crumb/db";
import { ThreadSuggestionCard, type ThreadSuggestion } from "./ThreadSuggestionCard";
import { ExternalTicketTile, type TicketView } from "./ExternalTicketTile";
import { FixPanel, type FixView } from "./FixPanel";
import { RoutePanel, type RouteView } from "./RoutePanel";
import { ReplaySessionCard, type ReplayCardData } from "./ReplaySessionCard";
import { PageLogsCard } from "./PageLogsCard";
import { UsageBreadcrumbCard, type UsageBreadcrumbEntry } from "./UsageBreadcrumbCard";
import { MergePanel, type ThreadMergeData } from "./MergePanel";
import { PhiPanel } from "./PhiPanel";
import type { PhiPanelData } from "@/lib/privacy/phi-panel";
import { PipelinePanel } from "./PipelinePanel";
import { RecordsPanel, type LinkedRecordView } from "./RecordsPanel";
import { EvidencePanel } from "./EvidencePanel";
import { TellPanel } from "./TellPanel";
import { Info } from "../../insights/charts";
import type { TellPerson } from "@/lib/items/mutations";
import type { EvidenceRow } from "@/lib/signals/evidence";
import { PortalPanel, type PortalPanelData } from "./PortalPanel";
import type { ThreadPipeline } from "@/lib/pipeline-db";
import type { ItemScore } from "@/lib/scoring-db";
import { ScoreCard } from "./ScoreCard";
import type { TicketProvider } from "@/lib/ticket-providers";
import { cut, firstLetter } from "@/lib/cut";

const reEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Wraps `@Teammate Name` occurrences in a styled chip. Longest names first so
// "@Lina Rivers" wins over "@Lina". Names not matching a teammate stay plain.
function MentionText({ body, names }: { body: string; names: string[] }) {
  if (names.length === 0 || !body.includes("@")) return <>{body}</>;
  const sorted = [...names].sort((a, b) => b.length - a.length).map(reEscape).filter(Boolean);
  if (sorted.length === 0) return <>{body}</>;
  const re = new RegExp(`@(?:${sorted.join("|")})`, "gi");
  const out: React.ReactNode[] = [];
  let last = 0, key = 0, m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    if (m.index > last) out.push(body.slice(last, m.index));
    out.push(<span key={key++} className="mention">{m[0]}</span>);
    last = m.index + m[0].length;
  }
  if (last < body.length) out.push(body.slice(last));
  return <>{out}</>;
}

function humanBytes(b: number): string {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${(b / 1024 / 1024).toFixed(1)} MB`;
}

function AttachmentPill({ a }: { a: ThreadAttachment }) {
  // A voice note plays in place; the pill below still downloads it.
  if (a.contentType.toLowerCase().startsWith("audio/")) {
    return (
      <div className="col gap-1" style={{ width: "100%", maxWidth: 360 }}>
        <audio controls preload="metadata" src={`/api/v1/uploads/${a.id}`} style={{ width: "100%", height: 36 }}>
          <a href={`/api/v1/uploads/${a.id}`}>{a.filename}</a>
        </audio>
        <span className="text-2xs muted">Voice note · {humanBytes(a.sizeBytes)}</span>
      </div>
    );
  }
  return (
    <a
      href={`/api/v1/uploads/${a.id}`}
      target="_blank"
      rel="noreferrer"
      className="row gap-2 center"
      style={{
        textDecoration: "none",
        color: "var(--ink)",
        border: "var(--border)",
        borderRadius: "var(--r-sm)",
        padding: "6px 10px",
        background: "var(--surface)",
        fontSize: "var(--fs-xs)",
        maxWidth: "100%",
      }}
    >
      <Ic.attach style={{ width: 12, height: 12, opacity: 0.6 }} />
      <span className="truncate" style={{ minWidth: 0 }}>{a.filename}</span>
      <span className="text-2xs muted mono">{humanBytes(a.sizeBytes)}</span>
    </a>
  );
}

export type ThreadAttachment = {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
};

export type ThreadMessage = {
  id: string;
  kind: "vendor" | "customer" | "system";
  authorName: string;
  authorInitials: string;
  body: string;
  internal: boolean;
  createdAt: string;
  attachments: ThreadAttachment[];
};

export type ThreadStatusEvent = {
  id: string;
  fromStatus: string | null;
  toStatus: string;
  reason: string | null;
  byName: string | null;
  // The decision owner, when the decision log asked for one.
  ownerName?: string | null;
  at: string;
};

// Who the Trail credits with a status event. No teammate behind it means the
// customer when they closed it themselves (resolved) or sent it from the
// widget (the opening event of a widget or legacy item); any other unattributed
// move is automation.
export function trailActor(
  e: Pick<ThreadStatusEvent, "byName" | "fromStatus" | "toStatus">, submitterName: string, source: string | null,
): string {
  if (e.byName) return e.byName;
  if (e.toStatus === "resolved" || (e.fromStatus === null && autoNotifiesSubmitter(source))) return submitterName;
  return "System";
}

// A customer-notification ledger entry: the moment the customer heard back.
export type ThreadNotice = {
  id: string;
  kind: "reply" | "status";
  toStatus: string | null;
  at: string;
};

// A Crumb Line chat that ended in this request, shown as a log in the Trail.
export type ThreadChat = {
  id: string;
  channel: string;
  handedOff: boolean;
  handoffReason: string | null;
  at: string;
  // replaced: the model's own words, held back by the check, and why.
  lines: Array<{ role: string; body: string; at: string; replaced?: string | null }>;
};

export type ThreadData = {
  item: {
    shortId: string;
    title: string;
    body: string;
    type: string;
    status: string;
    externalProvider: TicketProvider | null;
    externalTicketId: string | null;
    externalTicketUrl: string | null;
    externalStatus: string | null;
    externalSyncedAt: string | null;
    /** Every linked ticket, oldest first (the external* fields above are their rollup). */
    tickets: TicketView[];
    createdAt: string;
    detectedLang: string | null;
    titleTranslated: string | null;
    bodyTranslated: string | null;
    // Where it came in (null for native items) and an http(s) link back to it.
    source: string | null;
    sourceUrl: string | null;
    // Where the customer was when they wrote in (widget submissions): an
    // http(s) page link, one device line and the referring host. Null when
    // nothing was captured.
    context: {
      pageUrl: string | null;
      pageLabel: string | null;
      pageTitle: string | null;
      device: string | null;
      userAgent: string | null;
      referrerHost: string | null;
      // Mobile SDK reports queued offline: "Written offline, sent 3 hours later".
      sentLater: string | null;
      // Sent by a mobile SDK (it sends the OS): "the iOS app" in place of "the widget".
      app: string | null;
      // Bug reports: the page's last errors before the customer wrote in.
      errors: Array<{ t: string; kind: "error" | "console" | "network"; msg: string }>;
    } | null;
  };
  notifyPlan: ItemNotifyPlan;
  // Customers whose requests were merged into this one that an outcome email
  // also reaches (mergedReach in lib/items/mutations).
  mergedReach: number;
  account: { id: string; name: string; arrCents: number; renewal: string | null; risk: { word: string; high: boolean; why: string[] } | null };
  submitter: { name: string; initials: string };
  assignee: { id: string; initials: string; name: string } | null;
  messages: ThreadMessage[];
  events: ThreadStatusEvent[];
  notices: ThreadNotice[];
  chats?: ThreadChat[];
  teammates: { id: string; name: string; initials: string }[];
  // Planned, Set aside and Won't ship ask for a reason and an owner.
  decisionLog?: boolean;
  // Revenue impact over a location > account > parent hierarchy, counted once.
  impact?: { arrCents: number; locations: number; accounts: number; parents: number } | null;
  // Its team (Automation), first-reply due time and the choices.
  queue?: { id: string | null; dueAt: number | null; options: Array<{ value: string; label: string }> };
  // When a teammate said they'd write again: "ship" or a day (lib/promise).
  promise: string | null;
  initiative: ThreadInitiativeOption | null;
  initiativeOptions: ThreadInitiativeOption[];
  canManageInitiatives: boolean;
  area: AreaPanelData;
  fields: { defs: FieldDef[]; values: CustomValues };
  suggestion: ThreadSuggestion | null;
  // "Fix with AI": null where it isn't offered (plan, no GitHub, the demo).
  fix: { latest: FixView | null; merged: boolean; turnedDown: boolean } | null;
  // Where the team's rules sent it (lib/flow). Null when they don't say.
  route?: RouteView | null;
  workspaceIntegrations: {
    linearInstalledAt: string | null;
    jiraInstalledAt: string | null;
    githubInstalledAt: string | null;
    integrationsAllowed: boolean;
    trackers?: Array<"azure_devops" | "servicenow">;
  };
  aiTicketAvailable: boolean;
  aiReplyAvailable: boolean;
  replay: ReplayCardData | null;
  // What the page logged before the customer sent it, oldest first.
  pageLogs: PageLog[] | null;
  usageBreadcrumb: UsageBreadcrumbEntry[] | null;
  merge: ThreadMergeData;
  // CRM deals and renewals; null when the workspace has none.
  pipeline: (ThreadPipeline & { nowMs: number }) | null;
  linkedRecords?: LinkedRecordView[];
  evidence?: EvidenceRow[];
  tell?: { status: string; people: TellPerson[] } | null;
  // The workspace's own score (Settings > Scoring); null for the revenue default.
  score: ItemScore | null;
  // Posted on the public ideas portal; null for every other request.
  portal: PortalPanelData | null;
  // Health information card; null when PHI protection is off (lib/privacy/phi-panel).
  phi?: PhiPanelData | null;
};

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

// "First reply due in 3h" or "First reply 2h overdue".
function relAge(iso: string): string {
  const d = Date.now() - new Date(iso).getTime();
  const units: Array<[string, number]> = [
    ["w", 1000 * 60 * 60 * 24 * 7],
    ["d", 1000 * 60 * 60 * 24],
    ["h", 1000 * 60 * 60],
    ["m", 1000 * 60],
  ];
  if (d < 60_000) return "now";
  for (const [u, ms] of units) if (d >= ms) return `${Math.floor(d / ms)}${u}`;
  return "now";
}

function chatSpeaker(role: string, customer: string): string {
  return role === "customer" ? customer : role === "agent" ? "Chat assistant" : "Team";
}

// Why the assistant stopped and left the request to the team.
function chatHandoffLabel(reason: string | null): string {
  switch (reason) {
    case "safety": return "safety alert, needs a person now";
    case "asked": return "asked for a person";
    case "angry": return "upset, needs a person";
    case "cancel": return "wants to cancel";
    case "billing": return "billing question";
    case "sales": return "sales question";
    case "limit": return "long chat, needs a person";
    default: return "needs a person";
  }
}

const ALL_KEY = "crumb-all-details";

type TrailEntry =
  | { kind: "message"; at: string; msg: ThreadMessage }
  | { kind: "event";   at: string; event: ThreadStatusEvent }
  | { kind: "notice";  at: string; notice: ThreadNotice }
  | { kind: "chat";    at: string; chat: ThreadChat };

// `aiUpgrade`: the server-rendered upgrade notice, on a Cloud plan without AI;
// the AI draft shows locked and opens it. `ticketAiUpgrade` is the same for
// the ticket modal's "Suggest with AI".
export function ThreadView({ data, canWrite, isAdmin = false, aiUpgrade, ticketAiUpgrade, demo = false }: {
  data: ThreadData; canWrite: boolean; isAdmin?: boolean; aiUpgrade?: ReactNode; ticketAiUpgrade?: ReactNode; demo?: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  // Set when the Engineering tile creates a ticket. The tile then remounts
  // linked (its key) without the button that had focus, so the new ticket's
  // link takes it instead of <body>.
  const focusTicketLink = useRef(false);
  const { item, notifyPlan, mergedReach, account, submitter, assignee, messages, events, notices, chats, teammates, initiative, initiativeOptions, canManageInitiatives, area, fields, suggestion, workspaceIntegrations, fix, aiTicketAvailable, aiReplyAvailable, replay, usageBreadcrumb, merge } = data;
  const teammateNames = useMemo(() => teammates.map(t => t.name), [teammates]);
  const first = firstName(submitter.name);
  // With email off, the team's last reply is saved but nobody was emailed. The
  // ledger (customer_notifications) says whether an email did go out for it.
  const due = data.queue?.dueAt != null ? dueText(data.queue.dueAt, Date.now()) : null;
  const lastReply = [...messages].reverse().find(m => m.kind === "vendor" && !m.internal);
  const unsentId = lastReply && !notifyPlan.replies.willEmail && notifyPlan.replies.reason === "not_configured"
    && !notices.some(n => n.kind === "reply" && new Date(n.at).getTime() >= new Date(lastReply.createdAt).getTime() - 5_000) ? lastReply.id : null;
  // Who an outcome email reaches: the submitter (by their plan) and the merged requesters.
  const emailees = statusEmailees(first, notifyPlan.status.willEmail, mergedReach);

  const customerMsgs = messages.filter(m => !m.internal);
  const internalMsgs = messages.filter(m => m.internal);

  const trail: TrailEntry[] = useMemo(() => {
    const all: TrailEntry[] = [
      ...messages.filter(m => !m.internal).map(msg => ({ kind: "message" as const, at: msg.createdAt, msg })),
      ...events.map(event => ({ kind: "event" as const, at: event.at, event })),
      ...notices.map(notice => ({ kind: "notice" as const, at: notice.at, notice })),
      ...(chats ?? []).map(chat => ({ kind: "chat" as const, at: chat.at, chat })),
    ];
    all.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
    return all;
  }, [messages, events, notices, chats]);

  const [tab, setTab] = useState<"customer" | "internal" | "trail">("customer");
  const [pending, startTransition] = useTransition();
  const promiseRow = (
    <div className="prop">
      <span className="text-sm muted">Remind me</span>
      {canWrite ? (
        <PromisePicker wide value={data.promise} disabled={pending} onChange={on => startTransition(async () => {
          if (await runAction(toast, () => changePromise(item.shortId, on))) router.refresh();
        })} />
      ) : <span className="text-sm">{promiseLabel(data.promise ?? "ship")}</span>}
    </div>
  );
  // The status waiting for its reason, and which control asked for it (the
  // Status card, or the compact bar on narrow screens), so the form opens there.
  const [reasonFor, setReasonFor] = useState<{ status: VendorStatus; at: "bar" | "card" } | null>(null);
  // Kept until the move lands, so an undone one reopens with its reason.
  const [reasonText, setReasonText] = useState("");
  // The decision owner picked in the reason form; null is "me".
  const [ownerId, setOwnerId] = useState<string | null>(null);
  const decisionLog = !!data.decisionLog;
  const [showTranslation, setShowTranslation] = useState(false);

  // Status moves show at once; one that emails the customer waits behind an
  // Undo toast first (see useStatusMove).
  const statusMove = useStatusMove({
    itemShortId: item.shortId,
    status: item.status,
    first,
    source: item.source,
    plan: notifyPlan.status,
    mergedReach,
    onMoved: () => setReasonText(""),
  });
  const shown = statusMove.shown;

  const progress = useMemo(() => trailProgress({
    status: shown,
    vendorReplied: messages.some(m => m.kind === "vendor" && !m.internal),
  }), [shown, messages]);

  const onTranslate = () => {
    startTransition(async () => {
      if (await runAction(toast, () => translateItem(item.shortId))) { setShowTranslation(true); router.refresh(); }
    });
  };

  const submitReason = () => {
    const reason = reasonText.trim();
    if (!reasonFor || !reason) return;
    setReasonFor(null);
    void statusMove.move(reasonFor.status, reason, needsOwner(reasonFor.status, decisionLog) ? ownerId : undefined);
  };

  // A status pick from the Status card or the compact bar. Going back to the
  // saved status is an undo, so it never asks for a reason.
  function pickStatus(s: VendorStatus, at: "bar" | "card") {
    if (s === shown) return;
    if (needsReason(s, decisionLog) && s !== item.status) { setReasonFor({ status: s, at }); return; }
    setReasonFor(null);
    void statusMove.move(s);
  }

  // Admins can delete the item or mark it as spam: useDeleteItems asks, then
  // the thread goes straight back to the page it was opened from, where Undo
  // still works and the item is already off the list.
  const leave = useLeave();
  const removeItems = useDeleteItems({ onHidden: () => leave("/inbox") });
  const remove = (mode: "delete" | "spam") => removeItems([{ shortId: item.shortId, title: item.title, mergedCount: merge.mergedCount }], mode);

  // Details-card property edits (person / type) — single-item, in place.
  function onAssign(value: string) {
    startTransition(async () => {
      if (await runAction(toast, () => assignItem(item.shortId, value === "__unassign" ? null : value))) router.refresh();
    });
  }

  function onType(value: string) {
    startTransition(async () => {
      if (await runAction(toast, () => updateType(item.shortId, value))) router.refresh();
    });
  }

  // The assignee picker, in the Details card and the compact bar alike.
  const assigneePicker = (
    <Dropdown
      size="sm"
      ariaLabel="Owner"
      placeholder="Nobody yet"
      value={assignee?.id ?? null}
      disabled={pending}
      searchable={teammates.length > 8}
      onChange={onAssign}
      options={[
        { value: "__unassign", label: "Nobody yet" },
        ...teammates.map(t => ({ value: t.id, label: t.name })),
      ]}
    />
  );

  // "Say why" for a reason-required status, under whichever control asked.
  function reasonForm(s: VendorStatus, at: "bar" | "card") {
    const l = statusLabel(s);
    const note = statusWillEmail(s, item.status, notifyPlan.status, mergedReach)
      && reasonNote(first, notifyPlan.status.willEmail, mergedReach);
    return (
      <div className="col gap-2" style={{
        flexBasis: "100%",
        margin: at === "card" ? "6px 0 10px" : 0,
        padding: 12,
        border: "var(--border)",
        borderRadius: "var(--r-sm)",
        background: "var(--surface-2)",
      }}>
        <textarea
          className="input"
          rows={3}
          aria-label={`Reason for ${l}`}
          placeholder={REASON_PLACEHOLDER[s] ?? REASON_PLANNED}
          value={reasonText}
          onChange={e => setReasonText(e.target.value)}
          disabled={statusMove.saving}
          autoFocus
        />
        {needsOwner(s, decisionLog) && (
          <div className="row gap-2 center">
            <span className="text-xs muted">Decision owner</span>
            <Dropdown
              size="sm"
              ariaLabel="Decision owner"
              value={ownerId ?? "__me"}
              disabled={statusMove.saving}
              searchable={teammates.length > 8}
              onChange={v => setOwnerId(v === "__me" ? null : v)}
              options={[{ value: "__me", label: "Me" }, ...teammates.map(t => ({ value: t.id, label: t.name }))]}
            />
          </div>
        )}
        {note && <span className="text-xs muted">{note}</span>}
        <div className="row gap-2">
          <Btn sm onClick={() => { setReasonFor(null); setReasonText(""); }} disabled={statusMove.saving}>Cancel</Btn>
          <Btn sm variant="primary" onClick={submitReason} disabled={statusMove.saving || !reasonText.trim()}>
            Mark {l}
          </Btn>
        </div>
      </div>
    );
  }

  // "All details" stays as this person left it, on every request.
  const [all, setAll] = useState(false);
  useEffect(() => { try { setAll(localStorage.getItem(ALL_KEY) === "1"); } catch { /* no storage: closed */ } }, []);
  const toggleAll = () => {
    setAll(!all);
    try { localStorage.setItem(ALL_KEY, all ? "0" : "1"); } catch { /* not remembered */ }
  };

  const visible = tab === "customer" ? customerMsgs : internalMsgs;

  return (
    <>
      <PageHead
        crumb={<><Link href="/inbox" style={{ color: "inherit" }}>Inbox</Link><Ic.chevR style={{ width: 10, height: 10 }} /><span className="mono">{item.shortId}</span></>}
        title={item.title}
        // Shared elements for the inbox→thread View Transition: the row's title
        // lifts into this heading and its loop dot blooms into the full trail.
        titleStyle={{ viewTransitionName: "vt-thread-title" }}
        actions={
          <>
            <span style={{ viewTransitionName: "vt-thread-trail", display: "inline-flex", lineHeight: 0 }}>
              <TrailDots progress={progress} size={14} />
            </span>
            <StatusPill status={shown as Status} />
            {item.externalTicketUrl && (
              <a href={item.externalTicketUrl} target="_blank" rel="noreferrer" className="btn" style={{ textDecoration: "none" }}>
                <Ic.link style={{ width: 12, height: 12 }} />{item.externalTicketId}
              </a>
            )}
            {isAdmin && (
              <>
                <Btn sm variant="ghost" onClick={() => remove("spam")}>Mark as spam</Btn>
                <Btn sm variant="ghost" onClick={() => remove("delete")}>Delete</Btn>
              </>
            )}
          </>
        }
      />

      {/* Under 1024px the side column drops below the whole conversation, so
          this bar keeps status and assignee in reach while reading, with the
          same handlers (globals.css .thread-bar; hidden on wider screens). */}
      {canWrite && (
        <div className="thread-bar">
          <span className="mono text-xs muted">{item.shortId}</span>
          <span className="row gap-2 center">
            <StatusDot status={shown as Status} />
            <Dropdown
              size="sm"
              ariaLabel="Status"
              placeholder={statusLabel(shown)}
              value={shown}
              disabled={statusMove.saving}
              onChange={s => pickStatus(s as VendorStatus, "bar")}
              options={[...VENDOR_STATUS_OPTIONS]}
            />
          </span>
          {assigneePicker}
          {reasonFor?.at === "bar" && reasonForm(reasonFor.status, "bar")}
        </div>
      )}

      <Dropdown
        size="sm"
        ariaLabel="Show"
        value={tab}
        onChange={v => setTab(v as typeof tab)}
        buttonStyle={{ width: "auto", minWidth: 150 }}
        className="dd-inline"
        options={[
          { value: "customer", label: `Customer · ${plural(customerMsgs.length, "message")}` },
          { value: "internal", label: `Internal · ${internalMsgs.length}` },
          { value: "trail", label: `Trail · ${trail.length}` },
        ]}
      />

      {item.detectedLang && item.detectedLang !== "en" && (
        <div className="row gap-3 center" style={{
          padding: "8px 12px", border: "var(--border)", borderRadius: "var(--r-sm)",
          background: "var(--surface-2)", flexWrap: "wrap",
        }}>
          <Ic.globe style={{ width: 14, height: 14, color: "var(--mute)", flexShrink: 0 }} />
          <span className="text-sm">This request is in <strong style={{ fontWeight: 500 }}>{item.detectedLang.toUpperCase()}</strong>.</span>
          {item.titleTranslated ? (
            <Btn sm variant="ghost" onClick={() => setShowTranslation(s => !s)}>
              {showTranslation ? "Hide translation" : "Show translation"}
            </Btn>
          ) : aiReplyAvailable && canWrite ? (
            <Btn sm onClick={onTranslate} disabled={pending} aria-busy={pending || undefined}>{pending ? "Translating…" : "Translate to English"}</Btn>
          ) : null}
        </div>
      )}

      {showTranslation && item.titleTranslated && (
        <Card>
          <CardHead title="Translation" after={<Pill ring>auto</Pill>} />
          <div className="card-body col gap-2">
            <span className="serif text-lg">{item.titleTranslated}</span>
            {item.bodyTranslated && <p className="text-md" style={{ margin: 0, lineHeight: 1.6, whiteSpace: "pre-wrap" }}>{item.bodyTranslated}</p>}
          </div>
        </Card>
      )}

      <div className="cols-2-1" style={{ alignItems: "start" }}>
        <Card>
          <div className="card-body col gap-5">
            {tab === "trail" ? (
              trail.length === 0 ? (
                <p className="text-sm muted" style={{ margin: 0 }}>
                  Nothing here yet.
                </p>
              ) : (
                // The loop made spatial: an ember spine draws itself top→bottom
                // (oldest → newest) and each crumb lands as the line reaches it,
                // so the trail is *seen* being followed. The closing crumb blooms
                // once at the end — "the customer heard back". All reveal-only:
                // the resting state is fully visible, and reduced motion shows
                // the whole trail static (see globals.css .trail-timeline).
                <div className="trail-timeline" style={{ "--n": trail.length } as CSSProperties}>
                  <span className="trail-spine" aria-hidden />
                  {/* Notice crumbs come only from the customer_notifications
                      ledger, which records emails a real provider accepted, so
                      "was told" and "loop closed" never show for an email that
                      didn't go out. */}
                  {trail.map((entry, i) => entry.kind === "chat" ? (
                    <div key={`c:${entry.chat.id}`} className="trail-node" style={{ "--i": i } as CSSProperties}>
                      <span className="trail-crumb message" aria-hidden />
                      <div className="trail-node-body col grow gap-1">
                        <span className="text-sm">
                          <span className="fw-med">{submitter.name}</span>
                          <span className="muted"> talked with the chat assistant</span>
                          {entry.chat.handedOff && (
                            <strong style={{ fontWeight: 500, color: entry.chat.handoffReason === "safety" ? "var(--danger, var(--ember))" : undefined }}>
                              {" · "}{chatHandoffLabel(entry.chat.handoffReason)}
                            </strong>
                          )}
                        </span>
                        <details className="chat-log">
                          <summary className="text-xs muted">Read the chat ({entry.chat.lines.filter(l => l.role !== "system").length} messages)</summary>
                          <div className="col gap-2" style={{ marginTop: 8 }}>
                            {entry.chat.lines.map((l, j) => (
                              <p key={j} className={`text-sm${l.role === "system" ? " muted" : ""}`} style={{ margin: 0, lineHeight: 1.55, whiteSpace: "pre-wrap", fontStyle: l.role === "system" ? "italic" : undefined }}>
                                {l.role !== "system" && <span className="fw-med">{chatSpeaker(l.role, submitter.name)}: </span>}
                                {l.body}
                                {l.replaced && <span className="text-xs muted" style={{ display: "block", marginTop: 2 }}>{l.replaced}</span>}
                              </p>
                            ))}
                          </div>
                        </details>
                      </div>
                      <span suppressHydrationWarning className="trail-node-age text-xs muted mono">{relAge(entry.at)}</span>
                    </div>
                  ) : entry.kind === "notice" ? (
                    <div key={`n:${entry.notice.id}`} className="trail-node" style={{ "--i": i } as CSSProperties}>
                      <span className="trail-crumb notice" aria-hidden />
                      <div className="trail-node-body col grow gap-1">
                        <span className="text-sm">
                          <span className="fw-med">{submitter.name}</span>
                          <span className="muted">
                            {entry.notice.kind === "reply"
                              ? " was notified of the reply"
                              : entry.notice.toStatus === "declined"
                                ? " was told it won’t ship"
                                : ` was told it's ${(entry.notice.toStatus ? statusLabel(entry.notice.toStatus) : "updated").toLowerCase()}`}
                          </span>
                          {entry.notice.kind === "status" && CLOSED_STATUSES.has(entry.notice.toStatus ?? "") && (
                            <strong style={{ fontWeight: 500, color: "var(--accent-deep)" }}> · closed</strong>
                          )}
                        </span>
                      </div>
                      <span suppressHydrationWarning className="trail-node-age text-xs muted mono">{relAge(entry.at)}</span>
                    </div>
                  ) : entry.kind === "event" ? (
                    <div key={`e:${entry.event.id}`} className="trail-node" style={{ "--i": i } as CSSProperties}>
                      <span className="trail-crumb event" aria-hidden />
                      <div className="trail-node-body col grow gap-1">
                        <span className="text-sm">
                          <span className="fw-med">{trailActor(entry.event, submitter.name, item.source)}</span>
                          <span className="muted">
                            {entry.event.fromStatus
                              ? ` moved status to `
                              : ` submitted as `}
                          </span>
                          <strong style={{ fontWeight: 500 }}>{statusLabel(entry.event.toStatus)}</strong>
                          {entry.event.fromStatus && (
                            <span className="muted text-xs"> (from {statusLabel(entry.event.fromStatus)})</span>
                          )}
                        </span>
                        {entry.event.reason && (
                          <p className="text-sm muted" style={{ margin: 0, lineHeight: 1.55, fontStyle: "italic" }}>
                            "{entry.event.reason}"
                          </p>
                        )}
                        {entry.event.ownerName && (
                          <span className="text-xs muted">Decision owner: {entry.event.ownerName}</span>
                        )}
                      </div>
                      <span suppressHydrationWarning className="trail-node-age text-xs muted mono">{relAge(entry.at)}</span>
                    </div>
                  ) : (
                    <div key={`m:${entry.msg.id}`} className="trail-node" style={{ "--i": i } as CSSProperties}>
                      <span className="trail-crumb message" aria-hidden />
                      <div className="trail-node-body col grow gap-1">
                        <span className="text-sm">
                          <span className="fw-med">{entry.msg.authorName}</span>
                          <span className="muted"> replied</span>
                        </span>
                        <p className="text-sm" style={{ margin: 0, lineHeight: 1.55, color: "var(--text)" }}>
                          {entry.msg.body.length > 160 ? cut(entry.msg.body, 159) + "…" : entry.msg.body}
                        </p>
                      </div>
                      <span suppressHydrationWarning className="trail-node-age text-xs muted mono">{relAge(entry.at)}</span>
                    </div>
                  ))}
                </div>
              )
            ) : (
              <>
                {visible.length === 0 && (
                  <p className="text-sm muted" style={{ margin: 0 }}>
                    {tab === "internal" ? "No internal notes yet. They stay private to your workspace." : "No customer messages yet."}
                  </p>
                )}

                {visible.map((m, i) => (
                  <div key={m.id}>
                    <div className="row start gap-4">
                      <Avatar kind={m.kind === "vendor" ? "ink" : ""} size="lg">{m.authorInitials}</Avatar>
                      <div className="col gap-2 grow">
                        <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
                          <span className="serif text-lg">{m.authorName}</span>
                          <span className="text-xs muted">·</span>
                          {m.kind === "vendor"
                            ? <Pill solid>Team</Pill>
                            : m.kind === "customer"
                              ? <Pill>{account.name}</Pill>
                              : <Pill>Crumb</Pill>}
                          {m.internal && <Pill solid><Ic.lock style={{ width: 10, height: 10 }} />Internal · private to your workspace</Pill>}
                          {m.id === unsentId && <Pill>Not emailed</Pill>}
                          <span suppressHydrationWarning className="text-xs muted mono" style={{ marginLeft: "auto" }}>{relAge(m.createdAt)}</span>
                        </div>
                        {m.internal ? (
                          // The darker paper tone notes are written on in the
                          // composer, so a note reads the same both places.
                          <div style={{
                            background: "var(--surface-2)",
                            border: "var(--border)",
                            borderRadius: "var(--r-sm)",
                            padding: "10px 12px",
                          }}>
                            <p className="text-md" style={{ margin: 0, lineHeight: 1.6, whiteSpace: "pre-wrap" }}>
                              <MentionText body={m.body} names={teammateNames} />
                            </p>
                          </div>
                        ) : (
                          m.body && (
                            <p className="text-md" style={{ margin: 0, lineHeight: 1.6, whiteSpace: "pre-wrap" }}>
                              {m.body}
                            </p>
                          )
                        )}
                        {m.attachments.length > 0 && (
                          <div className="row gap-2" style={{ flexWrap: "wrap", marginTop: 6 }}>
                            {m.attachments.map(a => <AttachmentPill key={a.id} a={a} />)}
                          </div>
                        )}
                      </div>
                    </div>
                    {i < visible.length - 1 && <hr className="divider" style={{ marginTop: 20 }} />}
                  </div>
                ))}
              </>
            )}
          </div>

          {/* Who a message reaches is the composer's Reply / Internal note
              switch; switching to the Internal tab flips it to a note, and
              back to Customer flips it to a reply. It's hidden (not
              unmounted) on the Trail, so a draft survives a look at it. */}
          <div hidden={tab === "trail"}>
            <ReplyComposer
              itemShortId={item.shortId}
              status={shown}
              submitterName={submitter.name}
              accountName={account.name}
              source={item.source}
              notifyPlan={notifyPlan}
              teammates={teammates}
              aiReplyAvailable={aiReplyAvailable}
              aiUpgrade={aiUpgrade}
              canWrite={canWrite}
              onSent={() => router.refresh()}
              tabMode={tab === "internal" ? "note" : tab === "customer" ? "reply" : undefined}
              mergedReach={mergedReach}
            />
          </div>
        </Card>

        {/* minWidth 0: a 1fr grid track otherwise grows to its longest nowrap
            line (a page or replay URL) instead of truncating it. */}
        <div className="col gap-4" style={{ minWidth: 0 }}>
          {/* Who this request belongs to, what they're worth, and the five things
              people change on it. The rest waits under All details. */}
          <Card id="details">
            <div className="card-body col gap-3">
              <Link href={`/accounts/${account.id}`} className="row gap-3 center"
                style={{ textDecoration: "none", color: "inherit" }}>
                <Avatar kind="ink">{firstLetter(account.name)}</Avatar>
                <div className="col grow">
                  <span className="fw-med text-md">{account.name}</span>
                  <span className="text-xs muted">{formatArr(account.arrCents, " ARR")}{merge.accountCount > 1 && ` · ${merge.accountCount} customers ask, ${formatArr(merge.combinedArrCents, " ARR")}`}</span>
                  {(account.renewal || account.risk) && (
                    <span className="text-xs" style={{ color: account.risk?.high || account.renewal ? "var(--rust-deep)" : "var(--amber-deep)" }}>
                      {[account.renewal, account.risk && `${account.risk.word}: ${account.risk.why.join(", ")}`].filter(Boolean).join(" · ")}
                    </span>
                  )}
                </div>
                <Ic.chevR style={{ width: 12, height: 12, color: "var(--mute-2)" }} />
              </Link>
              <div className="prop">
                <span className="text-sm muted">Status {canWrite && !notifyPlan.status.willEmail && (
                  <Info label="Who hears about a status change">{noEmailNote(notifyPlan.status, "status", first, item.source)}</Info>
                )}</span>
                {canWrite ? (
                  <Dropdown
                    size="sm"
                    ariaLabel="Status"
                    placeholder={statusLabel(shown)}
                    value={shown}
                    disabled={statusMove.saving}
                    onChange={s => pickStatus(s as VendorStatus, "card")}
                    options={VENDOR_STATUS_OPTIONS.map(({ value: s, label }) => ({
                      value: s, label,
                      hint: s === shown ? undefined : [
                        needsReason(s, decisionLog) && s !== item.status && "say why",
                        statusWillEmail(s, item.status, notifyPlan.status, mergedReach) && `emails ${emailees}`,
                      ].filter(Boolean).join(" · ") || undefined,
                    }))}
                  />
                ) : <span className="text-sm">{statusLabel(shown)}</span>}
              </div>
              {shown === "resolved" && <span className="text-xs" style={{ color: "var(--green-deep)" }}>The customer closed this request.</span>}
              {reasonFor?.at === "card" && reasonForm(reasonFor.status, "card")}
              {data.queue && data.queue.options.length > 0 && (
                <div className="prop">
                  <span className="text-sm muted">Team</span>
                  <div className="col gap-1">
                  {canWrite ? (
                    <Dropdown
                      size="sm"
                      ariaLabel="Team"
                      value={data.queue.id ?? "__none"}
                      disabled={pending}
                      onChange={v => startTransition(async () => {
                        if (await runAction(toast, () => setQueue(item.shortId, v === "__none" ? null : v))) router.refresh();
                      })}
                      options={[{ value: "__none", label: "No team" }, ...data.queue.options]}
                    />
                  ) : (
                    <span className="text-sm">{data.queue.options.find(o => o.value === data.queue?.id)?.label ?? "No team"}</span>
                  )}
                  </div>
                </div>
              )}
              {due && (
                <div className="prop">
                  <span className="text-sm muted">Answer</span>
                  <span suppressHydrationWarning className={`text-sm ${due.late ? "inbox-late" : ""}`}>{due.text}</span>
                </div>
              )}
              {data.promise && promiseRow}
              <div className="prop">
                <span className="text-sm muted">Owner</span>
                {canWrite ? assigneePicker : <span className="text-sm">{assignee?.name ?? "Nobody yet"}</span>}
              </div>
              <InitiativePanel
                itemShortId={item.shortId}
                current={initiative}
                options={initiativeOptions}
                canManage={canManageInitiatives}
              />
              <button type="button" className="linkish text-sm" aria-expanded={all} aria-controls="all-details" onClick={toggleAll}>
                {all ? "Fewer details" : "All details"}
              </button>
              {all && (
                <div className="col gap-3">
              {!data.promise && canWrite && promiseRow}
              <span className="eyebrow">Type</span>
              {canWrite ? (
                <Dropdown
                  size="sm"
                  ariaLabel="Type"
                  placeholder={item.type}
                  value={item.type}
                  disabled={pending}
                  onChange={onType}
                  options={[
                    { value: "bug", label: "Bug" },
                    { value: "idea", label: "Idea" },
                    { value: "question", label: "Question" },
                  ]}
                />
              ) : (
                <span className="text-sm" style={{ textTransform: "capitalize" }}>{item.type}</span>
              )}
              <span className="eyebrow">From</span>
              <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
                <Avatar size="sm">{submitter.initials}</Avatar>
                <span className="text-sm">{submitter.name}</span>
                {item.source && (item.sourceUrl ? (
                  <a href={item.sourceUrl} target="_blank" rel="noopener noreferrer" className="text-xs muted">
                    via {item.context?.app ?? sourceLabel(item.source)}
                  </a>
                ) : (
                  <span className="text-xs muted">via {item.context?.app ?? sourceLabel(item.source)}</span>
                ))}
              </div>
              {item.context && (
                <>
                  <span className="eyebrow">Submitted from</span>
                  <div className="col gap-1">
                    {item.context.pageUrl && (
                      <a href={item.context.pageUrl} target="_blank" rel="noopener noreferrer"
                        className="text-sm truncate" style={{ color: "var(--accent-deep)" }} title={item.context.pageUrl}>
                        {item.context.pageLabel}
                      </a>
                    )}
                    {item.context.pageTitle && (
                      <span className="text-xs muted truncate" title={item.context.pageTitle}>{item.context.pageTitle}</span>
                    )}
                    {item.context.device && (
                      <span className="text-xs muted" title={item.context.userAgent ?? undefined}>{item.context.device}</span>
                    )}
                    {item.context.referrerHost && (
                      <span className="text-xs muted truncate">Came from {item.context.referrerHost}</span>
                    )}
                    {item.context.sentLater && (
                      <span className="text-xs muted">{item.context.sentLater}</span>
                    )}
                    {item.context.errors.length > 0 && (
                      <details className="text-xs" style={{ marginTop: 4 }}>
                        <summary style={{ cursor: "pointer", color: "var(--rust-deep)" }}>
                          {item.context.errors.length} recent {item.context.errors.length === 1 ? "error" : "errors"} on the page
                        </summary>
                        <ul className="mono" style={{ margin: "6px 0 0", padding: 0, listStyle: "none", display: "grid", gap: 6 }}>
                          {item.context.errors.map((e, i) => (
                            <li key={i} style={{ wordBreak: "break-word", lineHeight: 1.45 }}>
                              <span className="muted">{e.kind === "network" ? "Request" : e.kind === "console" ? "Console" : "Error"} · </span>{e.msg}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </div>
                </>
              )}
              {data.impact && (
                <>
                  <span className="eyebrow">Revenue impact</span>
                  <span className="text-sm">
                    {formatArr(data.impact.arrCents, " ARR")}
                    <span className="muted"> · {[
                      data.impact.locations > 0 && plural(data.impact.locations, "location"),
                      data.impact.accounts > 0 && plural(data.impact.accounts, "account"),
                      data.impact.parents > 0 && plural(data.impact.parents, "parent group"),
                    ].filter(Boolean).join(" · ")}</span>
                  </span>
                </>
              )}
                </div>
              )}
            </div>
          </Card>

          {/* These ask for something, or show what the customer saw. */}
          {!!data.tell?.people.length && <TellPanel shortId={item.shortId} status={data.tell.status} people={data.tell.people} canWrite={canWrite && !demo} />}

          {data.phi && <PhiPanel shortId={item.shortId} data={data.phi} demo={demo} />}

          {!initiative && suggestion && canManageInitiatives && (
            <ThreadSuggestionCard suggestion={suggestion} itemShortId={item.shortId} />
          )}

          {canManageInitiatives && (all || merge.pendingSuggestion || merge.mergedInto) && (
            <MergePanel itemShortId={item.shortId} canManage={canWrite} merge={merge} />
          )}

          {fix && (all || fix.latest) && canManageInitiatives && !demo && <FixPanel itemShortId={item.shortId} fix={fix.latest} merged={fix.merged} turnedDown={fix.turnedDown} />}

          {/* Keyed by whether a ticket is linked, so linking or unlinking
              starts the tile afresh: an unlink doesn't bring back the closed
              create modal (and its tracker call) from before the link. */}
          <ExternalTicketTile
            key={item.tickets.length ? "linked" : "unlinked"}
            itemShortId={item.shortId}
            itemTitle={item.title}
            itemBody={item.body}
            aiAvailable={aiTicketAvailable}
            aiUpgrade={demo ? null : ticketAiUpgrade}
            demo={demo}
            focusLinkRef={focusTicketLink}
            isAdmin={isAdmin}
            workspace={workspaceIntegrations}
            item={{
              externalProvider:  item.externalProvider,
              externalTicketId:  item.externalTicketId,
              externalTicketUrl: item.externalTicketUrl,
              externalStatus:    item.externalStatus,
              externalSyncedAt:  item.externalSyncedAt,
              tickets:           item.tickets,
            }}
          />

          {!!data.evidence?.length && <EvidencePanel rows={data.evidence} canWrite={canWrite && !demo} />}

          {replay && <ReplaySessionCard replay={replay} />}

          {!!data.pageLogs?.length && <PageLogsCard lines={data.pageLogs} sentAt={item.createdAt} />}

          {all && (
            <div id="all-details" className="col gap-4">
              {data.portal && <PortalPanel itemShortId={item.shortId} data={data.portal} canModerate={canWrite && !demo} />}

              {data.score && <ScoreCard score={data.score} />}

              {!!data.linkedRecords?.length && <RecordsPanel records={data.linkedRecords} />}

              {data.pipeline && (
                <PipelinePanel itemShortId={item.shortId} data={data.pipeline} canManage={canManageInitiatives && !demo} nowMs={data.pipeline.nowMs} />
              )}

              <AreaPanel itemShortId={item.shortId} data={area} canManage={canManageInitiatives} />

              <CustomFieldsCard
                entity="item"
                target={item.shortId}
                fields={fields.defs}
                values={fields.values}
                canEdit={canManageInitiatives && !demo}
                isAdmin={isAdmin && !demo}
              />

              {data.route && <RoutePanel itemShortId={item.shortId} route={data.route} canMove={canManageInitiatives && !demo} canFix={!!fix} />}

              {usageBreadcrumb && usageBreadcrumb.length > 0 && <UsageBreadcrumbCard entries={usageBreadcrumb} />}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
