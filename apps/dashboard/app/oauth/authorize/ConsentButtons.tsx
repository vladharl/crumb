"use client";

import { useState, useTransition } from "react";
import { Btn, Switch } from "@crumb/ui";
import { answerConsent, type Consent } from "./actions";

/** `settings`: this person may also let the app change settings. Off until they switch it on. */
export function ConsentButtons({ settings, ...c }: Consent & { settings: boolean }) {
  const [pending, start] = useTransition();
  const [on, setOn] = useState(false);
  return (
    <>
      {settings && (
        <div className="row gap-3 center">
          <span className="text-sm grow">Also let it change settings, connections, team and privacy</span>
          <Switch on={on} label="Let it change settings" disabled={pending} onClick={() => setOn(v => !v)} />
        </div>
      )}
      <div className="row gap-2">
        <Btn variant="primary" disabled={pending} onClick={() => start(() => answerConsent(c, true, on))}>Allow</Btn>
        <Btn variant="ghost" disabled={pending} onClick={() => start(() => answerConsent(c, false))}>Cancel</Btn>
      </div>
    </>
  );
}
