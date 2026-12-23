"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Btn, Dropdown, Ic } from "@crumb/ui";
import { errorMessage } from "@/lib/action-error";
import type { FixAuto as Settings } from "@/lib/fix/auto";
import { mintTestToken } from "@/app/(app)/settings/install/actions";
import { saveFixAuto } from "./fix-actions";

const MODES: Array<{ value: Settings["mode"]; label: string }> = [
  { value: "off", label: "Wait for a teammate" },
  { value: "test", label: "Fix it" },
  { value: "ship", label: "Fix and ship it" },
];

// GitHub card, admins: what the test customer's bug reports start, and the page
// where a teammate plays them. Real customers' reports follow the rules in
// Automation.
export function FixAuto({ repo, mode, testUrl }: { repo: string; mode: Settings["mode"]; testUrl: string | null }) {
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
    <div className="col gap-2" style={{ maxWidth: 420 }}>
      <div className="col gap-1">
        <span className="text-xs muted">When the test customer reports a bug</span>
        <Dropdown ariaLabel="When the test customer reports a bug" value={mode} disabled={pending} buttonStyle={{ width: "100%" }}
          options={MODES} onChange={(v) => { if (v !== mode) save({ mode: v, testUrl: testUrl ?? "" }); }} />
      </div>
      {mode === "ship" && (
        <p className="text-xs muted" style={{ margin: 0 }}>
          No review, one fix for each click on Play the customer. Also set <span className="mono">CRUMB_SHIP</span> to <span className="mono">true</span> in{" "}
          <a href={`https://github.com/${repo}/settings/variables/actions`} target="_blank" rel="noreferrer" style={{ color: "inherit" }}>the repository&apos;s variables</a>.
        </p>
      )}
      {mode !== "off" && (
        <form className="row gap-2 center" onSubmit={(e) => { e.preventDefault(); save({ mode, testUrl: url }); }}>
          <input className="input" type="url" aria-label="Test page with the widget" placeholder="https:// test page with the widget"
            value={url} onChange={(e) => setUrl(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
          {url.trim() !== (testUrl ?? "")
            ? <Btn sm type="submit" disabled={pending}>Save</Btn>
            : testUrl && <Btn sm variant="primary" type="button" icon={<Ic.user style={{ width: 11, height: 11 }} />} disabled={pending} onClick={play}>Play the customer</Btn>}
        </form>
      )}
      <Link href="/automation/auto-fix" className="text-xs" style={{ color: "var(--ink)" }}>Set what real customers' reports start</Link>
      {error && <p role="alert" className="text-xs" style={{ margin: 0, color: "var(--err-text)" }}>{errorMessage(error)}</p>}
    </div>
  );
}
