"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useConfirm } from "@/components/confirm";
import { useGone } from "@/components/fresh";
import { useToast } from "@/components/toast";
import { cancelWaitingMove, runAction, sendAfterDelay, STATUS_EMAIL_DELAY_MS } from "@/components/ReplyComposer";
import { errorMessage } from "@/lib/action-error";
import { deleteItems } from "@/app/(app)/items/delete-actions";

type Mode = "delete" | "spam";
// mergedCount: requests merged into it, not counting any that are in the
// selection themselves.
type Target = { shortId: string; title: string; mergedCount: number };

export type DeleteItemsOptions = {
  onHidden?: (shortIds: string[]) => void;
};

// The server's cap (DELETE_MAX, lib/items/delete.ts), checked here first so a
// bigger selection is turned down before anything disappears.
const DELETE_MAX = 50;

// What goes, what spam does on top, and that nobody hears about it.
function confirmCopy(list: Target[], mode: Mode) {
  const n = list.length;
  const one = n === 1;
  const merged = list.reduce((sum, i) => sum + i.mergedCount, 0);
  const mergedNoun = merged === 1 ? "1 request" : `${merged} requests`;
  const named = one ? `“${list[0]!.title}”` : `These ${n} requests`;
  if (mode === "spam") {
    return {
      title: one ? "Mark this as spam?" : `Mark ${n} requests as spam?`,
      body: `${named} will be deleted for good, and ${one ? "its submitter is" : "their submitters are"} blocked: new feedback and email replies from them are turned away. ${merged > 0 ? `The ${mergedNoun} merged into ${one ? "it" : "them"} ${merged === 1 ? "goes" : "go"} back to the inbox. ` : ""}Nobody is emailed. You can undo right after.`,
      confirmLabel: "Mark as spam",
      // Other people sent those, so spam never takes them along.
      optionLabel: null,
    };
  }
  return {
    title: one ? "Delete this request?" : `Delete ${n} requests?`,
    body: `${named} and ${one ? "its conversation" : "their conversations"} will be deleted for good. ${one ? "It stops" : "They stop"} counting toward ARR and Insights, and nobody is emailed. You can undo right after.`,
    confirmLabel: one ? "Delete" : `Delete ${n}`,
    optionLabel: merged > 0 ? `Also delete the ${mergedNoun} merged into ${one ? "it" : "them"}` : null,
  };
}

function hiddenMessage(n: number, mode: Mode): string {
  if (mode === "spam") return n === 1 ? "Marked as spam." : `${n} requests marked as spam.`;
  return n === 1 ? "Request deleted." : `${n} requests deleted.`;
}

type Remove = (list: Target[], mode: Mode, opts: DeleteItemsOptions) => void;
const RemoveCtx = createContext<Remove>(() => {});
const threadHref = (shortId: string) => `/thread/${shortId}`;

/**
 * Holds waiting deletes for the whole app (AppShell), so Undo survives moving
 * between pages: a thread can go back to where it was opened from right away.
 */
export function DeleteItemsProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const { hide, show } = useGone();
  // The flush of each delete still inside its Undo window.
  const waiting = useRef(new Set<() => void>());

  // Leaving the app commits a waiting delete now, rather than on a timer
  // nothing is left to undo it from.
  useEffect(() => {
    const flushes = waiting.current;
    return () => { for (const flush of [...flushes]) flush(); };
  }, []);

  async function commit(shortIds: string[], mode: Mode, withMerged: boolean) {
    const n = shortIds.length;
    const res = await runAction(toast, () => deleteItems(shortIds, mode, withMerged));
    if (!res) show(shortIds.map(threadHref));
    // The action's answer carries the page it was sent from. Moving to another
    // page meanwhile drops that answer, so ask for the page on screen.
    router.refresh();
    const k = res?.restored ?? 0;
    if (k > 0) {
      toast.show({ message: `Unmerged ${k} ${k === 1 ? "request that was" : "requests that were"} merged into ${n === 1 ? "it" : "them"}.` });
    }
  }

  async function run(list: Target[], mode: Mode, opts: DeleteItemsOptions) {
    if (list.length === 0) return;
    if (list.length > DELETE_MAX) {
      toast.show({ message: errorMessage("too_many_items"), tone: "error" });
      return;
    }
    // On unless it's turned off: left behind, a merged request shows up in the
    // inbox as its original goes, which reads as a delete that didn't work.
    const { optionLabel, ...copy } = confirmCopy(list, mode);
    let withMerged = optionLabel !== null;
    const option = optionLabel === null ? undefined
      : { label: optionLabel, defaultChecked: true, onChange: (on: boolean) => { withMerged = on; } };
    if (!(await confirm({ ...copy, option, destructive: true }))) return;

    const shortIds = list.map(i => i.shortId);
    const hrefs = shortIds.map(threadHref);
    // A status email still waiting about one of these never goes out. Before
    // hiding, since that can unmount the control that would send it.
    for (const shortId of shortIds) cancelWaitingMove(shortId);
    hide(hrefs);
    opts.onHidden?.(shortIds);

    let toastId = 0;
    const pending = sendAfterDelay(() => {
      // Committing, on time or early (page hidden or left): Undo is over.
      waiting.current.delete(pending.flush);
      toast.dismiss(toastId);
      void commit(shortIds, mode, withMerged);
    }, STATUS_EMAIL_DELAY_MS);
    waiting.current.add(pending.flush);
    toastId = toast.show({
      message: hiddenMessage(list.length, mode),
      duration: STATUS_EMAIL_DELAY_MS,
      action: {
        label: "Undo",
        onClick: () => {
          if (!pending.undo()) return;
          waiting.current.delete(pending.flush);
          show(hrefs);
          toast.show({ message: mode === "spam" ? "Undone. Nothing was deleted and nobody was blocked." : "Undone. Nothing was deleted." });
        },
      },
    });
  }

  const latest = useRef(run);
  latest.current = run;
  const remove = useCallback<Remove>((list, mode, opts) => { void latest.current(list, mode, opts); }, []);
  return <RemoveCtx.Provider value={remove}>{children}</RemoveCtx.Provider>;
}

/**
 * Delete or Mark as spam for a selection of items. Admins only: callers show
 * the entry to admins alone, and the server checks again. Confirms first, then
 * hides the items everywhere (useGone) behind an Undo toast and commits only
 * once the toast is over, like a status email (useStatusMove). Undo, or a
 * failed commit, brings them back. A waiting delete commits at once when the
 * tab is hidden or closed. `onHidden` runs as they disappear: a page about the
 * item leaves then (useLeave).
 */
export function useDeleteItems(
  opts: DeleteItemsOptions = {},
): (items: Target[], mode: Mode) => void {
  const remove = useContext(RemoveCtx);
  return (list, mode) => remove(list, mode, opts);
}

/** Short ids of items deleted here, from the moment they hide. */
export function useDeletedItems(): ReadonlySet<string> {
  const { gone } = useGone();
  return useMemo(() => new Set([...gone].filter(h => h.startsWith("/thread/")).map(h => h.slice("/thread/".length))), [gone]);
}
