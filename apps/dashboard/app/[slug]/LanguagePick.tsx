"use client";

import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Dropdown } from "@crumb/ui";
import { LOCALES, LOCALE_NAMES, type Locale } from "@/lib/i18n/locales";
import { setPublicLanguage } from "./actions";

// The public pages' language menu, at the foot of the page. The pick is kept
// in a cookie, so every public page of this site reads it.
export function LanguagePick({ locale, label }: { locale: Locale; label: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Dropdown
      size="sm"
      ariaLabel={label}
      value={locale}
      disabled={pending}
      className="dd-inline"
      buttonStyle={{ width: "auto" }}
      options={LOCALES.map(l => ({ value: l, label: LOCALE_NAMES[l] }))}
      onChange={v => start(async () => { await setPublicLanguage(v); router.refresh(); })}
    />
  );
}
