"use client";

import { useTransition } from "@/lib/use-save";
import { Btn } from "@crumb/ui";
import { answerConsent, type Consent } from "./actions";

export function ConsentButtons(c: Consent) {
  const [pending, start] = useTransition();
  return (
    <div className="row gap-2">
      <Btn variant="primary" disabled={pending} onClick={() => start(() => answerConsent(c, true))}>Allow</Btn>
      <Btn variant="ghost" disabled={pending} onClick={() => start(() => answerConsent(c, false))}>Cancel</Btn>
    </div>
  );
}
