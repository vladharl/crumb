"use client";

import { useCallback, useContext, useTransition as useReactTransition } from "react";
import { unstable_isUnrecognizedActionError, unstable_rethrow } from "next/navigation";
import { ToastCtx, type ToastOptions } from "@/components/toast";
import { errorMessage } from "./action-error";

// A server action that never gets an answer (the connection dropped, or a
// release replaced the server while the page was open) rejects. React hands a
// rejection inside a transition to the nearest error page, which throws away
// the form and everything typed in it. So saves go through the two helpers
// here, and the page stays as it was with a message on it.

/** Which of the texts in lib/action-error.ts fits a call that rejected. */
export function failureCode(e: unknown): "new_version" | "network" | "failed" {
  if (unstable_isUnrecognizedActionError(e)) return "new_version";
  // fetch rejects with a TypeError when nothing answered. An error thrown on
  // the server arrives with a digest instead.
  return e instanceof TypeError && /fetch|network|load failed/i.test(e.message) ? "network" : "failed";
}

export function failureToast(e: unknown): ToastOptions {
  const code = failureCode(e);
  const toast: ToastOptions = { message: errorMessage(code), tone: "error" };
  return code === "new_version"
    ? { ...toast, duration: 60_000, action: { label: "Reload", onClick: () => window.location.reload() } }
    : toast;
}

/**
 * React's useTransition, except that async work which rejects shows a toast
 * and leaves the page in place. Next's own redirects still go through.
 */
export function useTransition(): [boolean, (work: () => unknown) => void] {
  const [pending, start] = useReactTransition();
  const toast = useContext(ToastCtx);
  const safely = useCallback((work: () => unknown) => start(() => {
    const done = work();
    if (!(done instanceof Promise)) return;
    return done.then(() => {}, e => {
      unstable_rethrow(e);
      console.error(e);
      toast?.show(failureToast(e));
    });
  }), [start, toast]);
  return [pending, safely];
}

/**
 * For a change that is on screen before it is saved: a rejected call becomes
 * the { ok: false, error } that a refused one returns, with a sentence to
 * show, so one branch puts the old value back.
 */
export async function attempt<T>(call: Promise<T>): Promise<T | { ok: false; error: string }> {
  try {
    return await call;
  } catch (e) {
    unstable_rethrow(e);
    console.error(e);
    return { ok: false, error: errorMessage(failureCode(e)) };
  }
}
