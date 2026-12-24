"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Btn, Dropdown, Ic } from "@crumb/ui";
import { errorMessage } from "@/lib/action-error";
import type { FixAuto as Settings } from "@/lib/fix/auto";
import { mintTestToken } from "@/app/(app)/settings/install/actions";
import { saveFixAuto } from "./actions";
import { Info } from "../../insights/charts";
import s from "./auto-fix.module.css";

const MODES: Array<{ value: Settings["mode"]; label: string }> = [
  { value: "off", label: "Don't fix" },
  { value: "test", label: "Write a fix, a teammate approves" },
  { value: "ship", label: "Fix and ship, no approval" },
];

// Rows of the Fixes card, admins: what the test customer's bug reports start,
// and the page where a teammate plays them.
export function TestCustomer({ repo, mode, testUrl }: { repo: string; mode: Settings["mode"]; testUrl: string | null }) {
  const router = useRouter();
  const [url, setUrl] = useState(testUrl ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const save = (next: { mode: string; testUrl: string }) => start(async () => {
    setError(null);
    const r = await saveFixAuto(next).catch(() => ({ ok: false as const, error: "failed" }));
    if (r.ok) router.refresh(); else setError(r.error);
  });

  // The tab opens on the click, or a popup blocker stops it. The short-lived
  // token rides after the #, which browsers never send to a server.
  const play = () => {
    if (!testUrl) return;
    setError(null);
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    start(async () => {
      const r = await mintTestToken(mode === "ship").catch(() => ({ ok: false as const, error: "failed" }));
      if (r.ok && tab) tab.location.replace(`${testUrl}#crumb=${r.token}`);
      else { tab?.close(); setError(r.ok ? "popup_blocked" : r.error); }
    });
  };

  return (
    <>
      <span className="text-xs muted">Test customer&apos;s bugs <Info label="Who the test customer is">You, playing a customer on a page that has the widget. For demos and tries.</Info></span>
      <Dropdown ariaLabel="Test customer's bugs" value={mode} disabled={pending}
        options={MODES} onChange={(v) => { if (v !== mode) save({ mode: v, testUrl: testUrl ?? "" }); }} />
      {mode === "ship" && (
        <p className="text-xs muted" style={{ margin: 0, gridColumn: "1 / -1" }}>
          Each click on Play the customer ships one fix. The repository also needs <span className="mono">CRUMB_SHIP</span> set to <span className="mono">true</span> in{" "}
          <a href={`https://github.com/${repo}/settings/variables/actions`} target="_blank" rel="noreferrer" style={{ color: "inherit" }}>its variables</a>.
        </p>
      )}
      {mode !== "off" && (
        <>
          <label className="text-xs muted" htmlFor="af-page">Page with the widget</label>
          <form className={s.play} onSubmit={(e) => { e.preventDefault(); save({ mode, testUrl: url }); }}>
            <input id="af-page" className="input" type="url" placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} />
            {url.trim() !== (testUrl ?? "")
              ? <Btn sm type="submit" disabled={pending}>Save</Btn>
              : testUrl && <Btn sm variant="primary" type="button" icon={<Ic.user style={{ width: 11, height: 11 }} />} disabled={pending} onClick={play}>Play the customer</Btn>}
          </form>
        </>
      )}
      {error && <p role="alert" className="text-xs" style={{ margin: 0, gridColumn: "1 / -1", color: "var(--err-text)" }}>{errorMessage(error)}</p>}
    </>
  );
}
