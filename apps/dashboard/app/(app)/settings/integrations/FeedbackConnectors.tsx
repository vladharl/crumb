"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Dropdown, Pill } from "@crumb/ui";
import { Info } from "../../insights/charts";
import { useToast } from "@/components/toast";
import { useConfirm } from "@/components/confirm";
import { useAutoRefresh } from "@/components/fresh";
import { errorMessage } from "@/lib/action-error";
import { LocalDate } from "@/components/LocalDate";
import {
  connectFeedbackSource, startZendeskSignIn, disconnectFeedbackSource, estimateFeedbackBacklog, syncFeedbackNow,
} from "./FeedbackConnectorsActions";
import { isRedirectError } from "./connect-shared";
import type { BannerCopy } from "./banners";
import type { ConnectionView } from "@/lib/integrations/feedback/connections";
import type { FeedbackProvider } from "@/lib/integrations/feedback/types";
import { NOT_OFFERED } from "@/lib/integrations/feedback/offered";

type Field = { key: string; label: string; secret?: boolean; placeholder?: string; configKey?: keyof ConnectionView["config"] };
type ProviderDef = {
  id: FeedbackProvider;
  name: string;
  blurb: string;
  fields: Field[];
  credential: string; // what "rejected the …" names
  noun: string; // what a record is, for the connect-time estimate
  hostHint?: string; // how to fix a host Crumb refuses to call
};

// What each connector pulls + the creds it needs. Non-secret fields prefill from
// the saved config; secrets are write-only (blank, re-entered to update).
const PROVIDERS: ProviderDef[] = [
  {
    id: "zendesk",
    name: "Zendesk",
    blurb: "Support tickets",
    fields: [
      { key: "subdomain", label: "Subdomain", placeholder: "acme", configKey: "subdomain" },
      { key: "email", label: "Agent email", placeholder: "you@acme.com", configKey: "email" },
      { key: "apiToken", label: "API token", secret: true },
    ],
    credential: "API token",
    noun: "tickets",
    hostHint: 'Enter just the "acme" of acme.zendesk.com.',
  },
  {
    id: "freshdesk",
    name: "Freshdesk",
    blurb: "Support tickets",
    fields: [
      { key: "domain", label: "Domain", placeholder: "acme", configKey: "domain" },
      { key: "apiKey", label: "API key", secret: true },
    ],
    credential: "API key",
    noun: "tickets",
    hostHint: 'Enter just the "acme" of acme.freshdesk.com.',
  },
  {
    id: "intercom",
    name: "Intercom",
    blurb: "Conversations, and ARR from company monthly spend",
    fields: [{ key: "accessToken", label: "Access token", secret: true }],
    credential: "access token",
    noun: "conversations",
  },
  {
    id: "freshchat",
    name: "Freshchat",
    blurb: "Chat conversations",
    fields: [
      { key: "baseUrl", label: "API base URL", placeholder: "https://acme.freshchat.com/v2", configKey: "baseUrl" },
      { key: "apiToken", label: "API token", secret: true },
    ],
    credential: "API token",
    noun: "conversations",
    hostHint: "Use your Freshchat API URL, like https://acme.freshchat.com/v2.",
  },
  {
    id: "pendo",
    name: "Pendo",
    blurb: "Poll answers, and account usage and NPS",
    fields: [{ key: "integrationKey", label: "Integration key", secret: true }],
    credential: "integration key",
    noun: "poll answers",
  },
  {
    id: "qualtrics",
    name: "Qualtrics",
    blurb: "Survey answers (NPS, CSAT)",
    fields: [
      { key: "datacenter", label: "Datacenter ID", placeholder: "iad1", configKey: "datacenter" },
      { key: "surveyId", label: "Survey ID", placeholder: "SV_0abc123", configKey: "surveyId" },
      { key: "scoreQuestion", label: "Score question (optional)", placeholder: "QID1", configKey: "scoreQuestion" },
      { key: "apiToken", label: "API token", secret: true },
    ],
    credential: "API token",
    noun: "responses",
    hostHint: "Use the datacenter ID from Account settings > Qualtrics IDs (like iad1), a survey ID like SV_0abc123 and a question ID like QID1.",
  },
  {
    id: "gong",
    name: "Gong",
    blurb: "Call transcripts",
    fields: [
      { key: "accessKey", label: "Access key", secret: true },
      { key: "accessKeySecret", label: "Access key secret", secret: true },
      { key: "baseUrl", label: "Base URL (optional)", placeholder: "https://api.gong.io" },
    ],
    credential: "access key",
    noun: "calls",
    hostHint: "Use a Gong API URL like https://us-12345.api.gong.io, or leave it blank.",
  },
];

const LOOKBACK_OPTIONS = [
  { value: "0", label: "From now on" },
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
];

// The connector error codes (actions + the stored sync failure) in words.
// `connecting`: nothing is saved yet, so the fix is to try again, not reconnect.
function connectorError(code: string | null | undefined, def: ProviderDef, connecting = false): string {
  switch (code) {
    case "auth":           return `${def.name} rejected the ${def.credential}. ${connecting ? "Check it and try again." : "Reconnect it."}`;
    case "config":         return `${def.name} didn't accept the connection details. Check them and ${connecting ? "try again" : "reconnect"}.`;
    case "transient":      return "The last sync didn't finish. Crumb will retry automatically.";
    case "sync_running":   return "A sync is already running. This page updates when it finishes.";
    case "missing_fields": return "Fill in every field.";
    case "invalid_host":   return def.hostHint ?? errorMessage(code);
    case "not_connected":  return `${def.name} isn't connected.`;
    case "not_offered":    return `${def.name} can't be connected right now.`;
    case "not_entitled":   return "Your plan doesn't include feedback connectors.";
    default:               return errorMessage(code);
  }
}

// The connection's stored state as a note, or null when it's healthy.
function stateNote(conn: ConnectionView, def: ProviderDef): string | null {
  const code = conn.lastError;
  if (!code) return null;
  if (code === "transient" && conn.status === "error") {
    return "Syncing has failed several times in a row. Crumb keeps retrying every few hours, or use Sync now.";
  }
  if (code === "auth" || code === "config" || code === "transient") return connectorError(code, def);
  return "The last sync failed. Try Sync now, or reconnect.";
}

export function FeedbackConnectors({
  connections,
  canManage,
  aiEnabled,
  paused = false,
  zendeskSignIn = false,
  zendeskBanner = null,
}: {
  connections: ConnectionView[];
  canManage: boolean;
  aiEnabled: boolean;
  // The plan no longer includes connectors: nothing syncs, only disconnect works.
  paused?: boolean;
  // This server has Crumb's Zendesk client, so Zendesk signs in and takes no API token.
  zendeskSignIn?: boolean;
  // How a sign-in at Zendesk ended.
  zendeskBanner?: BannerCopy | null;
}) {
  const byProvider = new Map(connections.map((c) => [c.provider, c]));
  const shown = PROVIDERS.filter((p) => byProvider.has(p.id) || !(paused || NOT_OFFERED.has(p.id)));
  return (
    <>
      {shown.map((p) => (
        <ConnectorRow key={p.id} def={p} conn={byProvider.get(p.id)} canManage={canManage} aiEnabled={aiEnabled} paused={paused}
          signIn={p.id === "zendesk" && zendeskSignIn} banner={p.id === "zendesk" ? zendeskBanner : null} />
      ))}
    </>
  );
}

function ConnectorRow({
  def, conn, canManage, aiEnabled, paused, signIn, banner,
}: {
  def: ProviderDef; conn?: ConnectionView; canManage: boolean; aiEnabled: boolean; paused: boolean;
  signIn: boolean; banner: BannerCopy | null;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  // Another sync has this source: follow the page until its result shows.
  const [following, setFollowing] = useState(false);
  useAutoRefresh(following, 10_000, 5 * 60_000);
  const connected = !!conn;
  const note = conn ? stateNote(conn, def) : null;
  const canEdit = canManage && !paused;

  return (
    <div id={def.id} className="card">
      <div className="card-body col gap-2">
        <div className="row between center" style={{ flexWrap: "wrap", gap: 8 }}>
          <div className="col" style={{ gap: 2 }}>
            <span className="text-sm fw-med">
              {def.name}{" "}
              <Info label={`What happens with ${def.name}`}>
                {aiEnabled ? "New requests are added for you. Unclear ones wait in the Inbox." : "What comes in lands in the Inbox."}
              </Info>
            </span>
            <span className="text-xs muted">{def.blurb}</span>
          </div>
          <div className="row gap-2 center">
            {!connected ? (
              <Pill>Not connected</Pill>
            ) : paused ? (
              <Pill variant="muted">Paused</Pill>
            ) : conn!.status === "error" ? (
              <Pill variant="rust" dot>Error</Pill>
            ) : (
              <Pill ring ringFill>Connected</Pill>
            )}
            {canEdit && (
              <button type="button" className="btn sm ghost" onClick={() => setOpen((v) => !v)}>
                {open ? "Close" : connected ? "Update" : "Connect"}
              </button>
            )}
          </div>
        </div>

        {banner && (
          <p role={banner.kind === "err" ? "alert" : "status"} className="text-sm" style={{ margin: 0, color: banner.kind === "err" ? "var(--err-text)" : undefined }}>{banner.text}</p>
        )}

        {signIn && conn && !conn.config.oauth && !paused && (
          <p className="text-sm" style={{ margin: 0 }}>
            Zendesk ends API tokens on April 30, 2027. {canManage ? "Click Update and sign in" : "An admin has to sign in"} before then to keep this running.
          </p>
        )}

        {(paused || !canManage) && (
          <p className="text-xs muted" style={{ margin: 0 }}>
            {paused
              ? `Your plan no longer includes this, so nothing syncs. ${canManage ? "You" : "A workspace admin"} can still disconnect it.`
              : "Only workspace admins can connect or change this."}
          </p>
        )}

        {connected && (
          <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
            {/* Local time: the server's zone and the viewer's can differ. */}
            <span className="text-xs muted">
              {conn!.lastSyncedAt ? <>Last synced <LocalDate at={conn!.lastSyncedAt} time="today" /></> : "Not synced yet"}
              {note && !paused ? ` · ${note}` : ""}
            </span>
            {canManage && (
              <>
                {!paused && (
                  <button
                    type="button"
                    className="btn sm ghost"
                    disabled={pending}
                    onClick={() =>
                      start(async () => {
                        const r = await syncFeedbackNow(def.id);
                        setFollowing(!r.ok && r.error === "sync_running");
                        toast.show({ message: r.ok ? r.message ?? "Synced." : connectorError(r.error, def), tone: r.ok ? "default" : "error" });
                      })
                    }
                  >
                    Sync now
                  </button>
                )}
                <button
                  type="button"
                  className="btn sm ghost"
                  disabled={pending}
                  onClick={() =>
                    start(async () => {
                      if (!(await confirm({
                        title: `Disconnect ${def.name}?`,
                        body: NOT_OFFERED.has(def.id) ? `${def.name} can't be connected again right now.` : undefined,
                        confirmLabel: "Disconnect",
                      }))) return;
                      const r = await disconnectFeedbackSource(def.id);
                      toast.show({ message: r.ok ? "Disconnected." : connectorError(r.error, def), tone: r.ok ? "default" : "error" });
                    })
                  }
                >
                  Disconnect
                </button>
              </>
            )}
          </div>
        )}

        {open && canEdit && (
          signIn
            ? <ZendeskSignIn def={def} conn={conn} />
            : <ConnectForm def={def} conn={conn} aiEnabled={aiEnabled} onConnected={() => setOpen(false)} />
        )}
      </div>
    </div>
  );
}

// Zendesk's own sign-in page. Every Zendesk account has its own address, so
// Crumb asks for that first.
function ZendeskSignIn({ def, conn }: { def: ProviderDef; conn?: ConnectionView }) {
  const [sub, setSub] = useState(conn?.config.subdomain ?? "");
  const [days, setDays] = useState("7");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <form className="col gap-2" style={{ marginTop: 4 }} onSubmit={e => {
      e.preventDefault();
      setError(null);
      start(async () => {
        try {
          const r = await startZendeskSignIn(sub, Number(days));
          if (r) setError(connectorError(r.error, def));
        } catch (err) {
          if (isRedirectError(err)) throw err;
          setError("Couldn't open Zendesk. Try again.");
        }
      });
    }}>
      <p className="text-sm" style={{ margin: 0 }}>A Zendesk admin has to sign in, because Zendesk only lets admins export tickets.</p>
      <label className="col gap-1">
        <span className="eyebrow">Zendesk address</span>
        <span className="row gap-2 center">
          <input className="input" value={sub} onChange={e => setSub(e.target.value)} placeholder="acme" required disabled={pending}
            autoComplete="off" autoCapitalize="none" spellCheck={false} style={{ flex: 1, minWidth: 0 }} />
          <span className="text-sm muted">.zendesk.com</span>
        </span>
      </label>
      {!conn && <FirstSync days={days} onChange={setDays} disabled={pending} />}
      <div className="row gap-2">
        <button type="submit" className="btn sm primary" disabled={pending || !sub.trim()}>{pending ? "Opening Zendesk…" : "Sign in with Zendesk"}</button>
      </div>
      {error && <span role="alert" className="text-xs" style={{ color: "var(--err-text)" }}>{error}</span>}
    </form>
  );
}

function FirstSync({ days, onChange, disabled }: { days: string; onChange: (v: string) => void; disabled: boolean }) {
  return (
    <div className="col gap-1">
      <span className="eyebrow">First sync</span>
      <Dropdown
        ariaLabel="How far back the first sync goes"
        value={days}
        onChange={onChange}
        disabled={disabled}
        buttonStyle={{ width: "100%" }}
        options={LOOKBACK_OPTIONS}
      />
    </div>
  );
}

// The fields a source needs, how far back to read, and the Connect button. A
// first connection says how much it will read before it saves anything.
function ConnectForm({ def, conn, aiEnabled, onConnected }: {
  def: ProviderDef; conn?: ConnectionView; aiEnabled: boolean; onConnected: () => void;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const [vals, setVals] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const f of def.fields) if (f.configKey) init[f.key] = (conn?.config?.[f.configKey] as string) ?? "";
    return init;
  });
  const [days, setDays] = useState("7");
  const [pending, start] = useTransition();
  const connected = !!conn;

  const connect = () =>
    start(async () => {
      if (!connected) {
        // Checks the credentials where the provider can count, before saving.
        const est = await estimateFeedbackBacklog(def.id, vals, Number(days));
        if (!est.ok) {
          toast.show({ message: connectorError(est.error, def, true), tone: "error" });
          return;
        }
        if (days !== "0" && est.count) {
          const ok = await confirm({
            title: `Pull about ${est.count.toLocaleString("en-US")} ${def.noun}?`,
            body: `${aiEnabled
              ? "Crumb reads each one with AI, from your monthly AI actions. When most of those are used, the rest wait in the Inbox for review."
              : "Each one lands in the Inbox for review."} Pick a shorter window to start smaller.`,
            confirmLabel: "Connect",
          });
          if (!ok) return;
        }
      }
      const r = await connectFeedbackSource(def.id, vals, Number(days));
      if (r.ok) {
        toast.show({ message: r.message ?? "Connected." });
        onConnected();
      } else {
        toast.show({ message: connectorError(r.error, def), tone: "error" });
      }
    });

  return (
    <div className="col gap-2" style={{ marginTop: 4 }}>
      {def.fields.map((f) => (
        <label key={f.key} className="col gap-1">
          <span className="eyebrow">{f.label}</span>
          <input
            className="input"
            type={f.secret ? "password" : "text"}
            value={vals[f.key] ?? ""}
            placeholder={f.secret && connected ? "Enter it again to update" : f.placeholder}
            onChange={(e) => setVals((v) => ({ ...v, [f.key]: e.target.value }))}
            disabled={pending}
            autoComplete="off"
          />
        </label>
      ))}
      {!connected && <FirstSync days={days} onChange={setDays} disabled={pending} />}
      <div className="row gap-2">
        <button type="button" className="btn sm" disabled={pending} onClick={connect}>
          {connected ? "Update connection" : "Connect"}
        </button>
      </div>
    </div>
  );
}

/** One source's form on its own, for the get started guide. The first sync starts right after. */
export function ConnectSource({ provider, aiEnabled, signIn = false }: { provider: FeedbackProvider; aiEnabled: boolean; signIn?: boolean }) {
  const router = useRouter();
  const def = PROVIDERS.find(p => p.id === provider)!;
  if (signIn) return <ZendeskSignIn def={def} />;
  return (
    <ConnectForm def={def} aiEnabled={aiEnabled} onConnected={() => {
      router.refresh();
      void syncFeedbackNow(provider).then(() => router.refresh(), () => {});
    }} />
  );
}
