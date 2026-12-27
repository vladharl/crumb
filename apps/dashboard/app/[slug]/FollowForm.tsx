"use client";

import { useId } from "react";
import { followPublic } from "./actions";
import { usePublicForm } from "./usePublicForm";
import type { Locale } from "@/lib/i18n/locales";
import { publicStrings } from "@/lib/i18n/public";

// An email box that follows one initiative (or every update, with no
// initiative). Works before hydration too: the form posts to the server action.
export function FollowForm({ slug, initiativeId, label, cta, locale }: {
  locale: Locale;
  slug: string;
  initiativeId: string | null;
  label: string;
  cta: string;
}) {
  const { state, pending, form } = usePublicForm(followPublic, null, locale);
  const id = useId();
  return (
    <form {...form} className="col gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="locale" value={locale} />
      {initiativeId && <input type="hidden" name="initiative" value={initiativeId} />}
      <label className="field-label" htmlFor={id}>{label}</label>
      <div className="row gap-2">
        <input
          id={id}
          name="email"
          type="email"
          required
          maxLength={254}
          autoComplete="email"
          placeholder={publicStrings(locale).emailPlaceholder}
          className="input"
          style={{ minWidth: 0 }}
          aria-describedby={`${id}-status`}
        />
        <button className="btn primary" disabled={pending}>{cta}</button>
      </div>
      <p
        id={`${id}-status`}
        role="status"
        className="text-xs"
        style={{ margin: 0, color: state && !state.ok ? "var(--err-text)" : "var(--text)" }}
      >
        {state?.message}
      </p>
    </form>
  );
}
