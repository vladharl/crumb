"use client";

import { useActionState, useState, useTransition, type FormEvent } from "react";
import { unstable_rethrow } from "next/navigation";
import { publicStrings } from "@/lib/i18n/public";
import type { Locale } from "@/lib/i18n/locales";

type State = { ok: boolean; message: string } | null;

/**
 * A form that posts to a server action. `action` is what a browser uses before
 * the page's JavaScript runs. After that `onSubmit` takes over and keeps what
 * was typed when the post is refused or the connection drops: through `action`
 * React empties the form after every answer, and a dropped connection replaces
 * the page.
 */
export function usePublicForm(send: (prev: State, form: FormData) => Promise<State>, initial: State, locale: Locale) {
  const [posted, action] = useActionState(send, initial);
  const [answer, setAnswer] = useState<State>(null);
  // React's own: a rejection never leaves the callback below.
  const [pending, start] = useTransition();
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending) return;
    const form = new FormData(e.currentTarget);
    start(async () => {
      try {
        setAnswer(await send(null, form));
      } catch (err) {
        unstable_rethrow(err);
        setAnswer({ ok: false, message: publicStrings(locale).notSent });
      }
    });
  };
  return { state: answer ?? posted, pending, form: { action, onSubmit } };
}
