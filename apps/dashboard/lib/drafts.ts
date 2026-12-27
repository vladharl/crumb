"use client";

import { createContext } from "react";

// A reply not sent yet, kept for as long as the browser tab is open, so
// leaving a request (Back, a link, a reload) and returning finds it again.
// Session storage, not local: a draft is about a customer, and shouldn't stay
// on a computer after the tab is closed.

export type ReplyDraft = { text: string; mode: "reply" | "note" };

/** Whose drafts these are: the member's id, which is one per workspace. */
export const DraftOwner = createContext("");

const PREFIX = "crumb-draft:";
const keyOf = (owner: string, itemShortId: string) => `${PREFIX}${owner}:${itemShortId}`;

export function readDraft(owner: string, itemShortId: string): ReplyDraft | null {
  try {
    const d = JSON.parse(sessionStorage.getItem(keyOf(owner, itemShortId)) ?? "null") as Partial<ReplyDraft> | null;
    return d && typeof d.text === "string" && d.text ? { text: d.text, mode: d.mode === "note" ? "note" : "reply" } : null;
  } catch {
    return null;
  }
}

export function keepDraft(owner: string, itemShortId: string, draft: ReplyDraft): void {
  try {
    if (draft.text) sessionStorage.setItem(keyOf(owner, itemShortId), JSON.stringify(draft));
    else sessionStorage.removeItem(keyOf(owner, itemShortId));
  } catch { /* storage is off or full: the draft lives as long as the page */ }
}

/** Signing out takes the drafts along. */
export function dropDrafts(): void {
  try {
    for (const k of Object.keys(sessionStorage)) if (k.startsWith(PREFIX)) sessionStorage.removeItem(k);
  } catch { /* nothing was kept */ }
}
