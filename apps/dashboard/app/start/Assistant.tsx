"use client";

import { useState } from "react";
import { Btn, Dropdown } from "@crumb/ui";
import { useAutoRefresh } from "@/components/fresh";
import { ASSISTANTS, assistantName, CLAUDE_LISTING, type Assistant } from "@/lib/setup";
import { CopyLine } from "./Guide";
import s from "./start.module.css";

/** Connect an assistant. The page follows the connection itself, so it moves on once Crumb sees it. */
export function AddAssistant({ address, cloud }: { address: string; cloud: boolean }) {
  const [app, setApp] = useState<Assistant | null>(null);
  const [waiting, setWaiting] = useState(false);
  useAutoRefresh(true, 4_000, 20 * 60_000);
  const name = app ? assistantName(app) : "your AI assistant";
  const listed = app === "claude" && cloud;
  return (
    <>
      <h1>Add Crumb to {name}</h1>
      <div className={s.body}>
        <Dropdown ariaLabel="Assistant" placeholder="Which one do you use?" value={app} options={[...ASSISTANTS]} buttonStyle={{ width: "100%", minHeight: 44 }}
          onChange={v => { setApp(v as Assistant); setWaiting(false); }} />
        {/* Copying the address counts as a start too. */}
        {app && <div className={s.box} onClickCapture={e => { if ((e.target as Element).closest("a, button")) setWaiting(true); }}>
          {listed ? (
            <>
              <ol className={s.how}><li>Open Crumb in Claude and choose <b>Connect</b>.</li><li>Sign in to Crumb and choose <b>Allow</b>.</li></ol>
              <div><a className="btn lg primary" href={CLAUDE_LISTING} target="_blank" rel="noopener noreferrer">Open in Claude</a></div>
            </>
          ) : app === "claude" ? (
            <>
              <ol className={s.how}><li>In Claude, add a custom connector with this address.</li><li>Sign in to Crumb and choose <b>Allow</b>.</li></ol>
              <CopyLine text={address} label="Copy the address" />
            </>
          ) : app === "claude_code" ? (
            <>
              <ol className={s.how}><li>Run this in your terminal.</li><li>In Claude Code, type <span className="mono">/mcp</span>, choose crumb and sign in.</li></ol>
              <CopyLine text={`claude mcp add --transport http crumb ${address}`} label="Copy the command" />
            </>
          ) : app === "chatgpt" ? (
            <>
              <ol className={s.how}>
                <li>Open <a href="https://chatgpt.com/plugins" target="_blank" rel="noopener noreferrer">ChatGPT&apos;s plugins</a>, press the plus and choose <b>Add custom MCP server</b>.</li>
                <li>Paste this address, then sign in to Crumb and choose <b>Allow</b>.</li>
              </ol>
              <CopyLine text={address} label="Copy the address" />
            </>
          ) : (
            <>
              <ol className={s.how}><li>Make a key on the <a href="/settings/api-keys" target="_blank" rel="noopener">API keys page</a>.</li><li>Add this address to your app, with the key.</li></ol>
              <CopyLine text={address} label="Copy the address" />
            </>
          )}
        </div>}
        {waiting && <p className={s.wait} role="status"><i aria-hidden="true" />Waiting for {name}</p>}
        {waiting && listed && <p className={s.note}>On a Claude Team or Enterprise plan, an owner adds Crumb first.</p>}
      </div>
    </>
  );
}

/** Something to ask, ready to paste. */
export function Asks({ asks }: { asks: readonly string[] }) {
  const [copied, setCopied] = useState<string | null>(null);
  return (
    <div className={s.asks}>
      {asks.map(a => (
        <div key={a} className={s.row}>
          <b>{a}</b>
          <Btn aria-label={`Copy: ${a}`} onClick={async () => {
            await navigator.clipboard.writeText(a).then(() => setCopied(a), () => {});
            setTimeout(() => setCopied(c => (c === a ? null : c)), 1600);
          }}>{copied === a ? "Copied" : "Copy"}</Btn>
        </div>
      ))}
    </div>
  );
}
