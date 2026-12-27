"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Card, CardHead, Dropdown, Field, Pill } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { errorMessage } from "@/lib/action-error";
import { saveNoticeSettings } from "../actions";
import s from "../notices.module.css";

const RATES = [60, 300, 600, 1200, 3000, 6000];

type Braze = { restUrl: string; eventName: string };
type Sfmc = { subdomain: string; clientId: string; eventKey: string; accountId: string };

export function NoticeSettings({ perMinute, braze, sfmc }: { perMinute: number; braze: Braze | null; sfmc: Sfmc | null }) {
  const [rate, setRate] = useState(String(perMinute));
  const [b, setB] = useState({ restUrl: braze?.restUrl ?? "", apiKey: "", eventName: braze?.eventName ?? "crumb_request_update" });
  const [m, setM] = useState({ subdomain: sfmc?.subdomain ?? "", clientId: sfmc?.clientId ?? "", clientSecret: "", eventKey: sfmc?.eventKey ?? "", accountId: sfmc?.accountId ?? "" });
  const [busy, start] = useTransition();
  const toast = useToast();
  const router = useRouter();
  const rates = RATES.includes(perMinute) ? RATES : [...RATES, perMinute].sort((x, y) => x - y);

  const save = (which: "rate" | "braze" | "sfmc" | "braze-off" | "sfmc-off") => start(async () => {
    const r = await saveNoticeSettings({
      perMinute: Number(rate),
      braze: which === "braze" ? b : which === "braze-off" ? "remove" : null,
      sfmc: which === "sfmc" ? m : which === "sfmc-off" ? "remove" : null,
    }).catch(() => null);
    if (!r?.ok) { toast.show({ message: errorMessage(r?.error), tone: "error" }); return; }
    toast.show({ message: which.endsWith("-off") ? "Removed." : "Saved." });
    if (which === "braze") setB(x => ({ ...x, apiKey: "" }));
    if (which === "sfmc") setM(x => ({ ...x, clientSecret: "" }));
    router.refresh();
  });

  return (
    <div className="col gap-4">
      <Card>
        <CardHead title="Send rate" />
        <div className="card-body">
          <div className={s.actions}>
            <div style={{ minWidth: 200 }}>
              <Dropdown value={rate} onChange={setRate} ariaLabel="Per minute"
                options={rates.map(n => ({ value: String(n), label: `${n.toLocaleString("en-US")} a minute` }))} />
            </div>
            <Btn sm onClick={() => save("rate")} disabled={busy || rate === String(perMinute)}>Save</Btn>
          </div>
        </div>
      </Card>

      <Card>
        <CardHead title="Braze" after={braze ? <Pill variant="green">Connected</Pill> : <Pill>Not set up</Pill>} />
        <div className="card-body">
          <div className={s.tool}>
            <div className={s.grid2}>
              <Field label="REST endpoint" help="Settings → APIs and Identifiers in Braze">
                <input className={s.input} value={b.restUrl} placeholder="https://rest.iad-01.braze.com" onChange={e => setB({ ...b, restUrl: e.target.value })} />
              </Field>
              <Field label="API key" help="Needs users.track">
                <input className={s.input} type="password" autoComplete="off" value={b.apiKey} placeholder={braze ? "Saved. Paste to replace" : ""} onChange={e => setB({ ...b, apiKey: e.target.value })} />
              </Field>
              <Field label="Event name" help="Start a campaign or Canvas on this custom event">
                <input className={s.input} value={b.eventName} onChange={e => setB({ ...b, eventName: e.target.value })} />
              </Field>
            </div>
            <div className={s.actions}>
              <Btn sm variant="primary" onClick={() => save("braze")} disabled={busy}>{braze ? "Save" : "Connect"}</Btn>
              {braze && <Btn sm variant="ghost" onClick={() => save("braze-off")} disabled={busy}>Remove</Btn>}
            </div>
          </div>
        </div>
      </Card>

      <Card>
        <CardHead title="Marketing Cloud" after={sfmc ? <Pill variant="green">Connected</Pill> : <Pill>Not set up</Pill>} />
        <div className="card-body">
          <div className={s.tool}>
            <div className={s.grid2}>
              <Field label="Subdomain" help="From the installed package's auth URL">
                <input className={s.input} value={m.subdomain} placeholder="mc563885gzs27c5t9-63k636ttgm" onChange={e => setM({ ...m, subdomain: e.target.value })} />
              </Field>
              <Field label="Entry event key" help="The journey's API event definition key">
                <input className={s.input} value={m.eventKey} onChange={e => setM({ ...m, eventKey: e.target.value })} />
              </Field>
              <Field label="Client ID">
                <input className={s.input} value={m.clientId} onChange={e => setM({ ...m, clientId: e.target.value })} />
              </Field>
              <Field label="Client secret" help="From a server-to-server installed package">
                <input className={s.input} type="password" autoComplete="off" value={m.clientSecret} placeholder={sfmc ? "Saved. Paste to replace" : ""} onChange={e => setM({ ...m, clientSecret: e.target.value })} />
              </Field>
              <Field label="Account ID (MID, optional)">
                <input className={s.input} value={m.accountId} inputMode="numeric" onChange={e => setM({ ...m, accountId: e.target.value })} />
              </Field>
            </div>
            <div className={s.actions}>
              <Btn sm variant="primary" onClick={() => save("sfmc")} disabled={busy}>{sfmc ? "Save" : "Connect"}</Btn>
              {sfmc && <Btn sm variant="ghost" onClick={() => save("sfmc-off")} disabled={busy}>Remove</Btn>}
            </div>
          </div>
        </div>
      </Card>
    </div>
  );
}
