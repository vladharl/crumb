"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { Dropdown } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { errorMessage } from "@/lib/action-error";
import { CUSTOMER_LANGS, LANG_NAMES } from "@/lib/email/customer-i18n";
import { setPersonLang } from "./people-actions";

const OPTIONS = [
  { value: "", label: "Auto", hint: "From their browser" },
  ...CUSTOMER_LANGS.map(l => ({ value: l, label: LANG_NAMES[l] })),
];

/** The language a person's customer emails go out in. */
export function LangPick({ accountUserId, name, value }: { accountUserId: string; name: string; value: string | null }) {
  const [v, setV] = useState(value ?? "");
  const [pending, start] = useTransition();
  const toast = useToast();
  return (
    <Dropdown size="sm" value={v} options={OPTIONS} disabled={pending} ariaLabel={`Email language for ${name}`}
      onChange={next => {
        const prev = v;
        setV(next);
        start(async () => {
          const r = await setPersonLang(accountUserId, next).catch(() => null);
          if (!r?.ok) { setV(prev); toast.show({ message: errorMessage(r?.error), tone: "error" }); }
        });
      }} />
  );
}
