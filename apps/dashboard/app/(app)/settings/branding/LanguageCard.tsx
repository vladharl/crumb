"use client";

import { useState } from "react";
import { attempt, useTransition } from "@/lib/use-save";
import { Card, CardHead, Dropdown } from "@crumb/ui";
import { errorMessage } from "@/lib/action-error";
import { LOCALES, LOCALE_NAMES, type Locale } from "@/lib/i18n/locales";
import { setCustomerLanguage } from "./actions";

// The language customers get when Crumb doesn't know theirs: emails to a
// customer with none on file, and the public pages for a browser in a
// language Crumb lacks. Everyone else gets their own.
export function LanguageCard({ initial, isAdmin }: { initial: Locale; isAdmin: boolean }) {
  const [value, setValue] = useState<Locale>(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const pick = (v: string) => {
    const prev = value;
    setValue(v as Locale);
    setError(null);
    start(async () => {
      const res = await attempt(setCustomerLanguage(v));
      if (!res.ok) { setValue(prev); setError(errorMessage(res.error)); }
    });
  };
  return (
    <Card>
      <CardHead title="Customer language" />
      <div className="card-body col gap-3">
        <p className="text-sm note">
          Emails and public pages use this when a customer’s own language isn’t known.
        </p>
        <div className="row">
          <Dropdown
            ariaLabel="Default customer language"
            value={value}
            disabled={!isAdmin || pending}
            options={LOCALES.map(l => ({ value: l, label: LOCALE_NAMES[l] }))}
            onChange={pick}
          />
        </div>
        {!isAdmin && <p className="text-xs muted note">Only workspace admins can change this.</p>}
        {error && <p role="alert" className="text-xs" style={{ color: "var(--err-text)", margin: 0 }}>{error}</p>}
      </div>
    </Card>
  );
}
