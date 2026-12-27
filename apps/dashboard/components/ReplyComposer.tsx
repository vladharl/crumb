"use client";

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Avatar, Btn, Dropdown, Ic, StatusDot, CLOSED_STATUSES, statusLabel } from "@crumb/ui";
import type { VendorStatus } from "@crumb/ui";
import { createReply, draftReplyAction, replyAndSetStatus, updateStatus } from "@/app/(app)/thread/[shortId]/actions";
import { errorMessage } from "@/lib/action-error";
import { statusEmailsCustomer, type NotifyPlan } from "@/lib/notify/customer-plan";
import { useConfirm } from "@/components/confirm";
import { useToast } from "@/components/toast";
import { ActionMenu } from "@/components/ActionMenu";
import { PromisePicker } from "@/components/PromisePicker";
import { guessPromise, promiseLabel, type PromiseOn } from "@/lib/promise";
import { Haptic } from "@/lib/haptics";
import { useDone } from "@/lib/useDone";

export type ComposerAttachment = {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
};

export type ComposerTeammate = { id: string; name: string; initials: string };

// Whether a reply / a status change will email the item's submitter
// (customerNotifyPlan, computed server-side where the email config lives).
export type ItemNotifyPlan = { replies: NotifyPlan; status: NotifyPlan };

type Mode = "reply" | "note";

function humanBytes(b: number): string {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${(b / 1024 / 1024).toFixed(1)} MB`;
}

// ── Copy: what the customer will (and won't) get ─────────────

// Where an item came in, for the thread's "via Zendesk" and the no-email copy.
const SOURCE_LABELS: Record<string, string> = {
  widget: "the widget", email: "email", slack: "Slack", extension: "the browser extension",
  gong: "Gong", zendesk: "Zendesk", intercom: "Intercom", freshdesk: "Freshdesk", freshchat: "Freshchat", pendo: "Pendo", qualtrics: "Qualtrics",
  mcp: "an AI assistant (MCP)", import: "an import from another tool", salesforce: "Salesforce", outlook: "Outlook",
  portal: "the ideas portal", github: "GitHub", discord: "Discord", line: "the chat assistant", servicenow: "ServiceNow",
  productboard: "a Productboard import", aha: "an Aha! import", canny: "a Canny import", experience_cloud: "an Experience Cloud import",
};

export function sourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? source;
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || "the customer";
}

// Why the customer won't be emailed, or null when they will. `kind` names the
// emails a per-kind mute turned off.
export function noEmailNote(plan: NotifyPlan, kind: "reply" | "status", first: string, source: string | null): string | null {
  if (plan.willEmail) return null;
  switch (plan.reason) {
    // An AI assistant logged it for the team: there's no conversation to follow up in.
    case "source":         return `This came in through ${source ? sourceLabel(source) : "another tool"}, so ${first} won't be emailed.${source === "mcp" ? "" : source === "servicenow" ? " Status changes are noted on the case." : " Follow up there too."}`;
    // A Crumb Line chat: the reply shows on the customer's chat page instead.
    case "no_email":       return source === "line"
      ? (kind === "reply" ? `There's no email address for ${first}. Your reply shows in their chat.` : `There's no email address for ${first}, so nothing gets emailed.`)
      : `There's no email address for ${first}, so nothing gets emailed.`;
    case "unsubscribed":   return `${first} unsubscribed from email, so nothing gets emailed.`;
    case "muted":          return `${first} turned off ${kind} emails, so nothing gets emailed.`;
    case "not_configured": return `Customer email is off, so ${first} won't be emailed.`;
  }
}

// The line beside the Reply / Internal note switch, in reply mode.
export function replyNote(plan: NotifyPlan, first: string, accountName: string, source: string | null): string {
  return noEmailNote(plan, "reply", first, source) ?? `Replying to ${first} at ${accountName}. They'll get this by email.`;
}

// `othersEmailed`: on a reply-and-close, the customers whose requests were
// merged in who got the outcome email (never the reply itself).
export function replySentMessage(emailed: boolean, first: string, closedAs?: string, othersEmailed = 0): string {
  const told = emailed
    ? `Reply sent to ${first} by email${closedAs ? `, and marked ${statusLabel(closedAs)}` : ""}.`
    : `Reply posted${closedAs ? ` and marked ${statusLabel(closedAs)}` : ""}. ${first} wasn't emailed.`;
  return closedAs && othersEmailed > 0
    ? `${told} ${othersWhoAsked(othersEmailed)} also got the ${statusLabel(closedAs)} email, without your reply.`
    : told;
}

// The reply-and-close confirm: what this item's customer gets (one email with
// the reply in it, or why nothing goes out), then the outcome email the
// customers whose requests were merged in get without the reply (`others`,
// from mergedReach).
export function closeConfirmBody(
  closeAs: "shipped" | "declined", first: string, plan: ItemNotifyPlan, source: string | null, others: number,
): string {
  const label = statusLabel(closeAs);
  const submitter = plan.status.willEmail || plan.replies.willEmail
    ? `${first} gets one email with your reply${closeAs === "declined" ? " as the reason" : ""}, and this is marked ${label}.`
    : noEmailNote(plan.status, "status", first, source);
  const merged = others > 0 && `${othersWhoAsked(others)} ${others === 1 ? "gets" : "get"} the ${label} email, without your reply.`;
  return [submitter, merged].filter(Boolean).join(" ");
}

// Cmd/Ctrl+Enter sends (the shortcut the Send button's title names), never
// mid-composition: with an IME that Enter commits the candidate text. Safari
// reports the committing keydown with isComposing false but keyCode 229.
export function isSendShortcut(e: {
  key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; keyCode: number;
  nativeEvent: { isComposing?: boolean };
}): boolean {
  return e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey
    && !e.nativeEvent.isComposing && e.keyCode !== 229;
}

// An AI draft joins the box below what's already written, never over it.
export function withAiDraft(current: string, draft: string): string {
  return current.trim() ? `${current.trimEnd()}\n\n${draft}` : draft;
}

// Will moving the item from `current` to `status` email anyone? The server's
// own rule (statusEmailsCustomer), gated by the submitter's plan, or reaching
// the customers whose requests were merged into this one (`others`, from
// mergedReach: the outcome email goes to them too, reason included).
export function statusWillEmail(status: string, current: string, plan: NotifyPlan, others = 0): boolean {
  return status !== current && statusEmailsCustomer(status) && (plan.willEmail || others > 0);
}

const othersWhoAsked = (n: number) => (n === 1 ? "1 other who asked" : `${n} others who asked`);

// Who a status email reaches: "Maya", "Maya and 2 others who asked", or just
// "2 others who asked" when Maya's own plan doesn't email her.
export function statusEmailees(first: string, submitter: boolean, others: number): string {
  if (others === 0) return first;
  return submitter ? `${first} and ${othersWhoAsked(others)}` : othersWhoAsked(others);
}

// Under a reason box: the reason goes to this item's customer only; people
// whose requests were merged in get the status without it.
export function reasonNote(first: string, submitter: boolean, others: number): string | null {
  if (others === 0) return null;
  const verb = others === 1 ? "gets" : "get";
  return submitter
    ? `Your reason is emailed to ${first} only. ${othersWhoAsked(others)} ${verb} the status without it.`
    : `${othersWhoAsked(others)} ${verb} the status email without your reason.`;
}

export function statusMovedMessage(status: string, first: string, emailed: boolean, othersEmailed = 0, queued = 0): string {
  const done = `Marked ${statusLabel(status)}.`;
  if (!statusEmailsCustomer(status)) return done;
  // A big merged group goes out as a notice (Notices page) at the workspace's rate.
  if (queued > 0) return `${done} ${first} ${emailed ? "was" : "wasn't"} emailed. ${queued.toLocaleString("en-US")} others who asked are queued to be emailed.`;
  if (othersEmailed === 0) return `${done} ${first} ${emailed ? "was" : "wasn't"} emailed.`;
  return emailed
    ? `${done} ${statusEmailees(first, true, othersEmailed)} were emailed.`
    : `${done} ${othersWhoAsked(othersEmailed)} ${othersEmailed === 1 ? "was" : "were"} emailed. ${first} wasn't.`;
}

// ── Actions: errors, and a beat to undo status emails ────────

type Toasts = ReturnType<typeof useToast>;

// Calls a server action. A failure (an error code, or a throw) becomes an error
// toast and returns null, so the caller can roll back.
export async function runAction<R extends { ok: boolean }>(
  toast: Toasts,
  call: () => Promise<R>,
): Promise<Extract<R, { ok: true }> | null> {
  try {
    const res = await call();
    if (res.ok) return res as Extract<R, { ok: true }>;
    toast.show({ message: errorMessage((res as { error?: string }).error), tone: "error" });
  } catch {
    toast.show({ message: errorMessage(null), tone: "error" });
  }
  return null;
}

// How long an AI draft (a reply here, a ticket in ExternalTicketModal) is
// waited on before the UI stops spinning and says so. The model can need a
// minute or more when it's waking up (the server gives it two), and the proxy
// in front drops a request at 100 seconds.
export const DRAFT_TIMEOUT_MS = 90_000;

// The call's own result, or a failure once `ms` pass (timeoutCode) or if it
// throws ("failed"), so nothing waits forever. A result landing after the
// timeout is dropped.
export function settle<T>(call: Promise<T>, ms: number, timeoutCode: string): Promise<T | { ok: false; error: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ ok: false; error: string }>(resolve => {
    timer = setTimeout(() => resolve({ ok: false, error: timeoutCode }), ms);
  });
  return Promise.race([call.catch(() => ({ ok: false as const, error: "failed" })), timeout])
    .finally(() => clearTimeout(timer));
}

export const STATUS_EMAIL_DELAY_MS = 6000;

// Calls `send` after `ms` unless undone first; undo() says whether it stopped
// the send in time, flush() sends now if it's still waiting. Hiding or leaving
// the page sends at once: a background tab may never run the timer, and a
// closed one drops it.
export function sendAfterDelay(send: () => void, ms: number): { undo: () => boolean; flush: () => void } {
  let waiting = true;
  const onHide = () => { if (document.visibilityState === "hidden") flush(); };
  const stop = () => {
    waiting = false;
    clearTimeout(timer);
    window.removeEventListener("pagehide", flush);
    document.removeEventListener("visibilitychange", onHide);
  };
  function flush() {
    if (!waiting) return;
    stop();
    send();
  }
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", onHide);
  const timer = setTimeout(flush, ms);
  return {
    undo: () => {
      if (!waiting) return false;
      stop();
      return true;
    },
    flush,
  };
}

// Moves still inside their undo window, by item. Every other status change
// for the item drops the waiting one first (cancelWaitingMove), so a late
// commit never overwrites a status set meanwhile with another control.
const waitingMoves = new Map<string, () => void>();

/** Drops the item's status move still waiting to send, if any. */
export function cancelWaitingMove(itemShortId: string): void {
  waitingMoves.get(itemShortId)?.();
}

/**
 * Status moves for one item, shared by the thread's Status card and the inbox
 * drawer. A move that will email anyone (the submitter, or the customers whose
 * requests were merged into it) shows at once but waits STATUS_EMAIL_DELAY_MS
 * behind an Undo toast before anything is sent, and Shipped asks first. Other
 * moves apply right away. A failed write rolls the shown status back and says
 * why. A waiting move sends at once when the page is hidden or this component
 * unmounts, and never once another status change for the item has started.
 */
export function useStatusMove({ itemShortId, status, first, source, plan, mergedReach = 0, onMoved }: {
  itemShortId: string;
  status: string;          // the server's status
  first: string;           // the submitter's first name
  source: string | null;
  plan: NotifyPlan;        // the submitter's status-email plan
  mergedReach?: number;    // merged requesters an outcome email also reaches (mergedReach)
  onMoved?: (status: VendorStatus) => void;
}) {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [optimistic, setOptimistic] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const waiting = useRef<{ undo: () => boolean; flush: () => void; toastId: number } | null>(null);
  const movedRef = useRef(onMoved);
  movedRef.current = onMoved;

  // The refreshed server status caught up: retire the overlay.
  useEffect(() => { setOptimistic(o => (o === status ? null : o)); }, [status]);

  // Leaving (another page, a collapsed drawer) sends a waiting move now,
  // rather than on a timer nothing is left to undo it from.
  useEffect(() => () => waiting.current?.flush(), [itemShortId]);

  // Drops the move waiting to send, if any; true when it stopped in time.
  function dropWaiting(): boolean {
    const w = waiting.current;
    if (!w) return false;
    waiting.current = null;
    waitingMoves.delete(itemShortId);
    toast.dismiss(w.toastId);
    return w.undo();
  }

  async function commit(next: VendorStatus, reason?: string, ownerId?: string | null) {
    setSaving(true);
    const res = await runAction(toast, () => updateStatus({ itemShortId, status: next, reason, ownerId }));
    setSaving(false);
    if (!res) { setOptimistic(null); return; }
    router.refresh();
    toast.show({ message: statusMovedMessage(next, first, res.emailed, res.mergedEmailed, res.mergedQueued ?? 0) });
    movedRef.current?.(next);
  }

  const who = statusEmailees(first, plan.willEmail, mergedReach);
  const undone = `Undone. ${mergedReach > 0 ? "Nobody was" : `${first} wasn't`} emailed.`;

  async function move(next: VendorStatus, reason?: string, ownerId?: string | null) {
    if (next === (optimistic ?? status)) return;
    // Back to where the server already is: that's an undo, nothing to write.
    if (next === status) {
      if (dropWaiting()) toast.show({ message: undone });
      setOptimistic(null);
      return;
    }
    const emails = statusWillEmail(next, status, plan, mergedReach);
    if (next === "shipped" && !(await confirm({
      title: "Mark this Shipped?",
      // Why the submitter isn't emailed (if they aren't), then who is.
      body: [noEmailNote(plan, "status", first, source), emails && `${who} will get an email saying it shipped.`]
        .filter(Boolean).join(" "),
      confirmLabel: "Mark Shipped",
    }))) return;
    // The latest choice wins: an earlier move still waiting, from here or
    // another control, never sends.
    cancelWaitingMove(itemShortId);
    setOptimistic(next);
    if (!emails) { await commit(next, reason, ownerId); return; }

    const pending = sendAfterDelay(() => {
      // Sending, on time or early (page hidden or left): Undo is over.
      const w = waiting.current;
      waiting.current = null;
      waitingMoves.delete(itemShortId);
      if (w) toast.dismiss(w.toastId);
      void commit(next, reason, ownerId);
    }, STATUS_EMAIL_DELAY_MS);
    const toastId = toast.show({
      message: `Marked ${statusLabel(next)}. Emailing ${who} in ${STATUS_EMAIL_DELAY_MS / 1000} seconds.`,
      duration: STATUS_EMAIL_DELAY_MS,
      action: {
        label: "Undo",
        onClick: () => {
          if (waiting.current?.toastId !== toastId || !dropWaiting()) return;
          setOptimistic(null);
          toast.show({ message: undone });
        },
      },
    });
    waiting.current = { ...pending, toastId };
    waitingMoves.set(itemShortId, () => { if (dropWaiting()) setOptimistic(null); });
  }

  return { shown: optimistic ?? status, saving, move };
}

// The mode an unsent inbox draft was written in, so a draft restored into a
// re-opened drawer never changes audience. Lives as long as the tab does; the
// drafts themselves are kept by the inbox.
const draftModes = new Map<string, Mode>();

// The mode a switch of the conversation's tab selects (Internal picks a note,
// Customer a reply, or a note for viewers, who can't reply), or null when the
// tab didn't change, so a restored draft keeps its audience.
export function modeForTabChange(prev: Mode | undefined, next: Mode | undefined, canWrite: boolean): Mode | null {
  if (!next || next === prev) return null;
  return canWrite ? next : "note";
}

/**
 * The reply / internal-note composer, shared by the thread and the inbox's
 * reply-in-place drawer (same @-mention autocomplete, attachments, AI draft,
 * and send semantics). Who a message reaches is the Reply / Internal note
 * switch (Reply by default). Switching the conversation to its Internal tab
 * flips it to Internal note, and back to Customer flips it to Reply (tabMode);
 * the switch can still be flipped by hand. The send button says the
 * consequence: "Send to Maya", or "Add note". The line beside the switch
 * says whether the customer will actually be emailed, from the same plan the
 * server sends by. Owns its draft + send state and toasts the outcome; the
 * parent is told when something lands (onSent, with the status it closed as).
 *
 * Draft persistence (defaultDraft + onDraftChange) lets the inbox keep an
 * unsent draft alive across a collapse without keeping the drawer mounted.
 */
export function ReplyComposer({
  itemShortId,
  status,
  submitterName,
  accountName,
  source,
  notifyPlan,
  teammates,
  aiReplyAvailable,
  aiUpgrade,
  canWrite,
  onSent,
  autoFocus = false,
  defaultDraft = "",
  onDraftChange,
  framed = true,
  tabMode,
  mergedReach = 0,
}: {
  itemShortId: string;
  // The item's status as shown; reply-and-close is offered only while open.
  status: string;
  submitterName: string;
  accountName: string;
  source: string | null;
  notifyPlan: ItemNotifyPlan;
  teammates: ComposerTeammate[];
  aiReplyAvailable: boolean;
  // On a Cloud plan without AI: the upgrade notice (UpgradeNotice, rendered
  // on the server), which a locked AI draft button opens.
  aiUpgrade?: ReactNode;
  canWrite: boolean;
  onSent?: (closedAs?: "shipped" | "declined") => void;
  autoFocus?: boolean;
  defaultDraft?: string;
  onDraftChange?: (value: string) => void;
  // `framed` (default) gives the thread's card-foot treatment; the inbox drawer
  // passes false for a borderless inset that the drawer's own padding frames.
  framed?: boolean;
  // The mode the conversation's active tab stands for ("note" on Internal,
  // "reply" on Customer, undefined on a tab without a composer).
  tabMode?: Mode;
  // Customers whose requests were merged into this one that a reply-and-close
  // outcome email also reaches (mergedReach in lib/items/mutations).
  mergedReach?: number;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const noteId = useId();
  const first = firstName(submitterName);
  // Viewers can only post notes, so they start there, as does a composer that
  // opens on the Internal tab.
  const [mode, setModeState] = useState<Mode>(
    () => (!canWrite || tabMode === "note" ? "note" : (defaultDraft && draftModes.get(itemShortId)) || "reply"),
  );
  const isNote = mode === "note";
  const [draft, setDraftState] = useState(defaultDraft);
  const [sending, setSending] = useState(false);
  const [pendingAttachments, setPendingAttachments] = useState<ComposerAttachment[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [draftFailed, setDraftFailed] = useState(false);
  const drafted = useDone(drafting, draftFailed);
  const [upgradeOpen, setUpgradeOpen] = useState(false);

  // When to write to them again. The words of the reply fill it in ("I'll write
  // here when it's live"), and a pick from the menu wins over them.
  const [picked, setPicked] = useState<PromiseOn | null | undefined>(undefined);
  const promise = picked !== undefined ? picked : guessPromise(draft);

  // Single setter so every draft mutation also notifies the parent (for the
  // inbox's per-row draft persistence). Thread callers omit onDraftChange.
  const setDraft = (value: string) => {
    setDraftState(value);
    onDraftChange?.(value);
  };

  // ── @-mention autocomplete (internal notes only) ──
  const taRef = useRef<HTMLTextAreaElement>(null);
  const caretAfter = useRef<number | null>(null);
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [mentionIdx, setMentionIdx] = useState(0);

  const setMode = (m: Mode) => {
    setModeState(m);
    setMention(null);
  };

  // Follow the conversation's tab when it changes (see modeForTabChange).
  const lastTab = useRef(tabMode);
  useEffect(() => {
    const next = modeForTabChange(lastTab.current, tabMode, canWrite);
    if (tabMode) lastTab.current = tabMode;
    if (next) setMode(next);
  }, [tabMode, canWrite]);

  // Keep the mode next to the inbox's persisted draft (see draftModes).
  const persisted = !!onDraftChange;
  useEffect(() => {
    if (!persisted) return;
    if (draft) draftModes.set(itemShortId, mode);
    else draftModes.delete(itemShortId);
  }, [persisted, draft, mode, itemShortId]);

  const mentionMatches = useMemo(() => {
    if (!mention) return [];
    const q = mention.query.toLowerCase();
    return teammates.filter(t => t.name.toLowerCase().startsWith(q)).slice(0, 6);
  }, [mention, teammates]);

  // Detect an in-progress "@query" at the caret: an @ at line/word start, where
  // the text after it is a prefix of at least one teammate name.
  function detectMention(value: string, caret: number) {
    if (!isNote) { setMention(null); return; }
    const upto = value.slice(0, caret);
    const at = upto.lastIndexOf("@");
    if (at < 0) { setMention(null); return; }
    if (at > 0 && !/\s/.test(value[at - 1]!)) { setMention(null); return; }
    const query = upto.slice(at + 1);
    if (query.includes("\n")) { setMention(null); return; }
    const ql = query.toLowerCase();
    const isPrefix = teammates.some(t => t.name.toLowerCase().startsWith(ql));
    if (!isPrefix) { setMention(null); return; }
    setMention({ start: at, query });
    setMentionIdx(0);
  }

  // The Undo toast for the last AI draft added below the vendor's text. It
  // restores that text only while the box still holds what the draft made, so
  // it goes away as soon as anything else changes the box.
  const aiUndo = useRef<number | null>(null);
  function dropAiUndo() {
    if (aiUndo.current != null) toast.dismiss(aiUndo.current);
    aiUndo.current = null;
  }

  function onDraftInput(e: React.ChangeEvent<HTMLTextAreaElement>) {
    dropAiUndo();
    setDraft(e.target.value);
    detectMention(e.target.value, e.target.selectionStart ?? e.target.value.length);
  }

  function pickMention(t: { id: string; name: string }) {
    if (!mention) return;
    const caret = taRef.current?.selectionStart ?? draft.length;
    const next = draft.slice(0, mention.start) + `@${t.name} ` + draft.slice(caret);
    caretAfter.current = mention.start + t.name.length + 2; // after "@Name "
    setDraft(next);
    setMention(null);
  }

  function onComposerKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (isSendShortcut(e)) {
      e.preventDefault();
      if (!sendDisabled) void onSend();
      return;
    }
    if (!mention || mentionMatches.length === 0) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setMentionIdx(i => (i + 1) % mentionMatches.length); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setMentionIdx(i => (i - 1 + mentionMatches.length) % mentionMatches.length); }
    else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pickMention(mentionMatches[Math.min(mentionIdx, mentionMatches.length - 1)]!); }
    else if (e.key === "Escape") { e.preventDefault(); setMention(null); }
  }

  // Restore the caret after a programmatic mention insertion.
  useEffect(() => {
    if (caretAfter.current != null && taRef.current) {
      const pos = caretAfter.current;
      caretAfter.current = null;
      taRef.current.focus();
      taRef.current.setSelectionRange(pos, pos);
    }
  }, [draft]);

  async function pickAndUpload() {
    setUploadError(null);
    // Spin up a hidden <input type="file"> on-demand so we don't clutter the
    // DOM with a permanently-mounted picker.
    const input = document.createElement("input");
    input.type = "file";
    // Single file per reply for v1 — keep the UX simple.
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      setUploading(true);
      try {
        const form = new FormData();
        form.append("file", file);
        const res = await fetch("/api/v1/uploads", { method: "POST", body: form });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setUploadError(data?.error || "Couldn't attach that file. Try again.");
        } else {
          setPendingAttachments(prev => [...prev, {
            id: data.id,
            filename: data.filename,
            contentType: data.content_type,
            sizeBytes: data.size_bytes,
          }]);
        }
      } catch (err) {
        setUploadError("Couldn't attach that file. Check your connection and try again.");
      } finally {
        setUploading(false);
      }
    };
    input.click();
  }

  function removePendingAttachment(id: string) {
    setPendingAttachments(prev => prev.filter(a => a.id !== id));
  }

  // A failed send keeps the draft and attachments for a retry; only a landed
  // one clears them.
  function landed() {
    dropAiUndo();
    setDraft("");
    setPendingAttachments([]);
    setPicked(undefined);
  }

  const onSend = async () => {
    const body = draft.trim();
    if (!body && pendingAttachments.length === 0) return;
    setSending(true);
    const res = await runAction(toast, () => createReply({
      itemShortId,
      body,
      internal: isNote,
      attachmentIds: pendingAttachments.map(a => a.id),
      ...(isNote ? {} : { promise }),
    }));
    setSending(false);
    if (!res) return;
    const again = !isNote && promise ? ` You'll be reminded ${promise === "ship" ? "when it ships" : `on ${promiseLabel(promise)}`}.` : "";
    landed();
    toast.show({ message: isNote ? "Note added. Only your team can see it." : replySentMessage(res.emailed, first) + again });
    onSent?.();
  };

  // Reply and close in one go: the customer gets one email (the outcome, with
  // this reply in it). For Won't ship the reply is the reason, so it needs text.
  // Shipped always asks first; Won't ship asks when it also emails the
  // customers whose requests were merged in. Either way the confirm says who
  // gets what.
  const onSendAndClose = async (closeAs: "shipped" | "declined") => {
    const body = draft.trim();
    if (closeAs === "shipped" || mergedReach > 0) {
      const label = statusLabel(closeAs);
      const ok = await confirm({
        title: `${closeVerb} and mark ${label}?`,
        body: closeConfirmBody(closeAs, first, notifyPlan, source, mergedReach),
        confirmLabel: `${closeVerb} and mark ${label}`,
      });
      if (!ok) return;
    }
    // This status wins over one still waiting out its undo window.
    cancelWaitingMove(itemShortId);
    setSending(true);
    const res = await runAction(toast, () => replyAndSetStatus({
      itemShortId,
      body,
      status: closeAs,
      attachmentIds: pendingAttachments.map(a => a.id),
    }));
    setSending(false);
    if (!res) return;
    landed();
    toast.show({ message: replySentMessage(res.emailed, first, closeAs, res.mergedEmailed) });
    onSent?.(closeAs);
  };

  // AI reply draft: fills an empty composer, or goes below what the vendor
  // already wrote with an Undo that puts their text back as it was. The
  // vendor edits and sends. A slow model unlocks the composer after
  // DRAFT_TIMEOUT_MS, and its late draft is dropped.
  const onDraft = async () => {
    setDrafting(true);
    setDraftFailed(false);
    const res = await settle(draftReplyAction(itemShortId), DRAFT_TIMEOUT_MS, "draft_timeout");
    setDraftFailed(!res.ok);
    setDrafting(false);
    if (!res.ok) {
      toast.show({
        message: res.error === "draft_timeout"
          ? "The AI took too long to answer. Try again, or write the reply yourself."
          : errorMessage(res.error),
        tone: "error",
      });
      return;
    }
    const before = draft;
    const next = withAiDraft(before, res.draft);
    caretAfter.current = next.length;
    setDraft(next);
    dropAiUndo();
    if (!before.trim()) return;
    const id = toast.show({
      message: "AI draft added below your text.",
      action: {
        label: "Undo",
        onClick: () => {
          if (aiUndo.current !== id) return;
          aiUndo.current = null;
          setDraft(before);
        },
      },
    });
    aiUndo.current = id;
  };

  const busy = sending || drafting;
  const empty = !draft.trim() && pendingAttachments.length === 0;
  const sendDisabled = busy || empty || (!canWrite && !isNote);
  const offerClose = !isNote && canWrite && !CLOSED_STATUSES.has(status);
  // It came from another tool, so the reply stays in Crumb. With email off it
  // still shows in the widget, so that one is a send.
  const saveOnly = !notifyPlan.replies.willEmail && notifyPlan.replies.reason === "source";
  const sendLabel = isNote ? "Add note" : notifyPlan.replies.willEmail ? `Send to ${first}`
    : saveOnly ? "Save, don't send" : "Send reply";
  // The verb for the two closing buttons follows the same rule.
  const closeVerb = saveOnly ? "Save" : "Send";
  // Shown locked, not hidden, where the plan leaves AI out.
  const aiLocked = !aiReplyAvailable && !!aiUpgrade && !isNote && canWrite;

  return (
    <div className={`${framed ? "card-foot" : "reply-composer-bare"} col gap-3`} style={{ alignItems: "stretch" }}>
      <div className="row gap-3 center" style={{ flexWrap: "wrap" }}>
        <Dropdown
          size="sm"
          ariaLabel="Who sees this message"
          value={isNote ? "note" : "reply"}
          onChange={v => setMode(v as "reply" | "note")}
          disabled={sending}
          buttonStyle={{ width: "auto", minWidth: 130 }}
          className="dd-inline"
          options={[
            { value: "reply", label: "Reply" },
            { value: "note", label: "Internal note" },
          ]}
        />
        {!isNote && canWrite && <PromisePicker value={promise} onChange={setPicked} disabled={busy} words="Remind me" />}
        <span id={noteId} className="text-xs muted" style={{ flex: "1 1 220px", lineHeight: 1.45 }}>
          {isNote
            ? "Only your team can see notes."
            : !canWrite
              ? "Viewers can only add internal notes."
              : replyNote(notifyPlan.replies, first, accountName, source)}
        </span>
      </div>
      <div style={{ position: "relative" }}>
        <textarea
          ref={taRef}
          className="input"
          rows={3}
          placeholder={isNote ? "Internal note. @ to mention" : `Reply to ${first}`}
          value={draft}
          onChange={onDraftInput}
          onKeyDown={onComposerKeyDown}
          onBlur={() => setTimeout(() => setMention(null), 120)}
          disabled={busy}
          autoFocus={autoFocus}
          aria-label={isNote ? "Internal note" : `Reply to ${first}`}
          aria-describedby={noteId}
          // Notes sit on the darker paper tone, so the mode reads at a glance.
          style={isNote ? { background: "var(--surface-2)" } : undefined}
        />
        {mention && mentionMatches.length > 0 && (
          <div className="mention-menu">
            {mentionMatches.map((t, i) => (
              <button
                key={t.id}
                type="button"
                className={`mention-opt${i === mentionIdx ? " active" : ""}`}
                onMouseDown={e => { e.preventDefault(); pickMention(t); }}
                onMouseEnter={() => setMentionIdx(i)}
              >
                <Avatar size="sm" kind="ink">{t.initials}</Avatar>
                <span className="truncate">{t.name}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {pendingAttachments.length > 0 && (
        <div className="row gap-2" style={{ flexWrap: "wrap" }}>
          {pendingAttachments.map(a => (
            <span key={a.id} className="row gap-2 center" style={{
              border: "var(--border)",
              borderRadius: "var(--r-sm)",
              padding: "4px 6px 4px 10px",
              background: "var(--surface)",
              fontSize: "var(--fs-xs)",
            }}>
              <Ic.attach style={{ width: 11, height: 11, opacity: 0.6 }} />
              <span className="truncate" style={{ maxWidth: 220 }}>{a.filename}</span>
              <span className="text-2xs muted mono">{humanBytes(a.sizeBytes)}</span>
              <button
                onClick={() => removePendingAttachment(a.id)}
                // A 25px hit area around the 11px icon; the margin keeps the chip's size.
                style={{ background: "none", border: 0, cursor: "pointer", padding: 7, margin: -5, lineHeight: 0, color: "var(--mute-2)" }}
                aria-label={`Remove ${a.filename}`}
              >
                <Ic.x style={{ width: 11, height: 11 }} />
              </button>
            </span>
          ))}
        </div>
      )}
      {uploadError && <span className="text-xs" style={{ color: "var(--err-text)" }}>{uploadError}</span>}
      <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
        <Btn
          variant="ghost"
          iconOnly
          icon={<Ic.attach style={{ width: 13, height: 13 }} />}
          onClick={pickAndUpload}
          disabled={busy || uploading}
          aria-label="Attach a file"
        />
        {aiReplyAvailable && !isNote && canWrite && (
          <Btn
            sm
            variant="ghost"
            icon={drafted ? <Ic.check style={{ width: 12, height: 12 }} /> : <Ic.sparkle style={{ width: 12, height: 12 }} />}
            onClick={onDraft}
            disabled={busy}
            aria-busy={drafting || undefined}
            data-done={drafted || undefined}
          >
            {drafting ? "Drafting…" : drafted ? "Drafted" : "AI draft"}
          </Btn>
        )}
        {aiLocked && (
          <Btn
            sm
            variant="ghost"
            icon={<Ic.lock style={{ width: 12, height: 12 }} />}
            aria-expanded={upgradeOpen}
            onClick={() => setUpgradeOpen(o => !o)}
          >
            AI draft
          </Btn>
        )}
        {uploading && <span className="text-xs muted">Uploading…</span>}
        <div style={{ flex: 1 }} />
        <Btn sm onClick={landed} disabled={busy || (!draft && pendingAttachments.length === 0)}>Clear</Btn>
        <div className="split-btn">
        <Haptic>
          <Btn
            sm
            variant="primary"
            icon={isNote ? <Ic.lock style={{ width: 12, height: 12 }} /> : saveOnly ? undefined : <Ic.send style={{ width: 12, height: 12 }} />}
            onClick={onSend}
            disabled={sendDisabled}
            title={`${sendLabel} (⌘Enter or Ctrl-Enter)`}
          >
            {sending ? (isNote ? "Adding…" : "Sending…") : sendLabel}
          </Btn>
        </Haptic>
        {/* Reply and close in one go, behind the arrow. Shipped asks first. */}
        {offerClose && (
          <ActionMenu
            label={`${closeVerb} and close`}
            className="btn sm primary icon-only"
            icon={<Ic.chevD style={{ width: 11, height: 11 }} />}
            disabled={sendDisabled}
            actions={(["shipped", "declined"] as const).map(s => ({
              label: `${closeVerb} and mark ${statusLabel(s)}`,
              icon: <StatusDot status={s} />,
              hint: s === "declined" ? "Your reply is the reason" : undefined,
              disabled: s === "declined" && !draft.trim(),
              onPick: () => void onSendAndClose(s),
            }))}
          />
        )}
        </div>
      </div>
      {aiLocked && upgradeOpen && aiUpgrade}
    </div>
  );
}
