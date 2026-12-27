"use client";

import { useEffect, useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Ic } from "@crumb/ui";
import { MultiPick } from "@/components/MultiPick";
import { useConfirm } from "@/components/confirm";
import { errorMessage } from "@/lib/action-error";
import type { Discord } from "@/lib/integrations/discord-config";
import { isRedirectError, connectErrorMessage } from "./connect-shared";
import { disconnectDiscord, listDiscordChannels, saveDiscord, startDiscordInstall, type ChannelOption } from "./discord-actions";

export function ConnectDiscordButton() {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="col gap-1">
      <Btn sm variant="primary" icon={<Ic.plug style={{ width: 12, height: 12 }} />} disabled={pending}
        onClick={() => start(async () => {
          setError(null);
          try {
            const r = await startDiscordInstall();
            if (r) setError(connectErrorMessage(r.error));
          } catch (e) {
            if (isRedirectError(e)) throw e;
            setError("Couldn't start the connection. Please try again.");
          }
        })}>
        {pending ? "Opening Discord…" : "Add Crumb to a server"}
      </Btn>
      {error && <span className="text-xs" style={{ color: "var(--err-text)" }}>{error}</span>}
    </div>
  );
}

// Which forums and channels the bot reads, and the reaction that files a
// message. Channel names load from Discord when the admin opens a picker.
export function DiscordSettings({ initial }: { initial: Discord }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [forums, setForums] = useState(initial.forums);
  const [channels, setChannels] = useState(initial.channels);
  const [emoji, setEmoji] = useState(initial.emoji);
  const [options, setOptions] = useState<{ forums: ChannelOption[]; channels: ChannelOption[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();

  const load = () => start(async () => {
    const r = await listDiscordChannels();
    if (r.ok) setOptions({ forums: r.forums, channels: r.channels });
    else setError(r.error);
  });

  // With channels already picked, show their names straight away.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (initial.forums.length || initial.channels.length) load(); }, []);

  const save = (patch: Partial<{ forums: string[]; channels: string[]; emoji: string }>) => {
    setError(null); setSaved(false);
    start(async () => {
      const r = await saveDiscord({ forums, channels, emoji, ...patch });
      if (r.ok) setSaved(true); else setError(errorMessage(r.error));
    });
  };

  const disconnect = async () => {
    if (!(await confirm({
      title: "Disconnect Discord?",
      body: "Posts stop coming in. Requests already filed stay. To remove the bot, kick it from the server in Discord.",
      confirmLabel: "Disconnect",
      destructive: true,
    }))) return;
    start(async () => {
      const r = await disconnectDiscord();
      if (r.ok) router.refresh(); else setError(errorMessage(r.error));
    });
  };

  return (
    <div className="col gap-4">
      {options ? (
        <div className="row gap-4" style={{ flexWrap: "wrap" }}>
          <div className="col gap-2" style={{ flex: "1 1 200px", minWidth: 0 }}>
            <div className="field-label">Forums</div>
            <MultiPick ariaLabel="Forums" none="None" disabled={pending} value={forums} options={options.forums}
              onChange={next => { setForums(next); save({ forums: next }); }} />
          </div>
          <div className="col gap-2" style={{ flex: "1 1 200px", minWidth: 0 }}>
            <div className="field-label">Channels</div>
            <MultiPick ariaLabel="Channels" none="None" disabled={pending} value={channels} options={options.channels}
              onChange={next => { setChannels(next); save({ channels: next }); }} />
          </div>
          <div className="col gap-2" style={{ flex: "0 0 96px" }}>
            <label className="field-label" htmlFor="dc-emoji">Reaction</label>
            <input id="dc-emoji" className="input" value={emoji} maxLength={32} style={{ textAlign: "center" }}
              onChange={e => setEmoji(e.target.value)} onBlur={() => emoji.trim() && emoji !== initial.emoji && save({ emoji })} />
          </div>
        </div>
      ) : (
        <button className="btn sm" disabled={pending} onClick={load} style={{ alignSelf: "flex-start" }}>
          {pending ? "Loading…" : "Choose forums and channels"}
        </button>
      )}
      <p className="text-xs muted note" style={{ margin: 0 }}>
        Moderators can also file any message: right-click it, then Apps, then {"\u201C"}File in Crumb{"\u201D"}.
      </p>
      <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
        <Btn sm disabled={pending} onClick={disconnect}>Disconnect</Btn>
        {error && <span role="alert" className="text-xs" style={{ color: "var(--err-text)" }}>{error}</span>}
        {saved && !error && <span role="status" className="text-xs muted">Saved.</span>}
      </div>
    </div>
  );
}
