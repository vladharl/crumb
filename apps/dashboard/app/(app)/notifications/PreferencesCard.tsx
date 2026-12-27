"use client";

import { useState } from "react";
import { attempt, useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Card, CardHead, Dropdown, Field, Switch } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { savePreferences, type PrefsInput } from "./actions";

export type PrefsState = {
  digestFrequency: "off" | "daily" | "weekly";
  newSubmissionRealtime: boolean;
  assignedRealtime: boolean;
  replyRealtime: boolean;
  mentionRealtime: boolean;
  insightAlertsRealtime: boolean;
  delivery: "email" | "slack" | "none";
};

type ToggleRow = {
  key: Exclude<keyof PrefsState, "digestFrequency" | "delivery">;
  label: string;
  /** What else the switch covers, when the label alone doesn't say. */
  hint?: string;
};

// One row per nudge lib/vendor-notify.ts actually sends. The eng-done alert
// (notifyEngDone) rides on assignedRealtime, so its row says so.
const ROWS: ToggleRow[] = [
  { key: "newSubmissionRealtime", label: "New feedback" },
  { key: "assignedRealtime",      label: "Assigned to me", hint: "Also when a linked ticket is marked done and the customer needs telling." },
  { key: "replyRealtime",         label: "Customer reply" },
  { key: "mentionRealtime",       label: "Mention" },
  { key: "insightAlertsRealtime", label: "Feedback spike", hint: "Admins only. At most once a week, when new requests run at twice the usual rate." },
];

export function PreferencesCard({
  initial,
  slackInstalled,
}: {
  initial: PrefsState;
  slackInstalled: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [prefs, setPrefs] = useState<PrefsState>(initial);
  const [pending, startTransition] = useTransition();
  const [savedAt, setSavedAt] = useState<number | null>(null);

  function update<K extends keyof PrefsInput>(key: K, value: PrefsInput[K]) {
    const before = prefs[key as keyof PrefsState];
    // Optimistic local update so the UI feels instant.
    setPrefs(prev => ({ ...prev, [key]: value as never }));
    startTransition(async () => {
      const res = await attempt(savePreferences({ [key]: value } as PrefsInput));
      if (res.ok) { setSavedAt(Date.now()); return; }
      setPrefs(prev => ({ ...prev, [key]: before }));
      toast.show({ message: res.error, tone: "error" });
    });
  }

  return (
    <Card>
      <CardHead
        title="Preferences"
        after={savedAt && !pending
          ? <span className="text-xs muted">Saved</span>
          : pending
            ? <span className="text-xs muted">Saving…</span>
            : null}
      />
      <div className="card-body col gap-4">
        <Field label="Email digest">
          <Dropdown
            ariaLabel="Email digest"
            value={prefs.digestFrequency}
            onChange={v => update("digestFrequency", v as typeof prefs.digestFrequency)}
            disabled={pending}
            options={[
              { value: "off", label: "Off" },
              { value: "daily", label: "Daily" },
              { value: "weekly", label: "Weekly" },
            ]}
          />
        </Field>

        <Field label="Where to deliver real-time nudges">
          {/* Slack works only once the workspace installs it. Until then the
              option stays listed and opens Settings → Connections, so it is
              a shortcut to connect it instead of a dead choice. */}
          <Dropdown
            ariaLabel="Where to deliver real-time nudges"
            value={prefs.delivery}
            onChange={v => v === "slack" && !slackInstalled
              ? router.push("/settings/integrations#slack")
              : update("delivery", v as typeof prefs.delivery)}
            disabled={pending}
            options={[
              { value: "email", label: "Email" },
              slackInstalled
                ? { value: "slack", label: "Slack" }
                : { value: "slack", label: "Slack · connect first", hint: "Connect Slack in Settings → Connections to enable" },
              { value: "none", label: "None" },
            ]}
          />
        </Field>

        <hr className="divider" />
        <span className="eyebrow">Real-time events</span>

        {ROWS.map(r => {
          const value = prefs[r.key];
          const hintId = r.hint ? `pref-hint-${r.key}` : undefined;
          return (
            <div key={r.key} className="row gap-3 center">
              {/* The switch is the button (no button around it). It's
                  disabled while a save is in flight, as the old wrapper was. */}
              <Switch on={value} label={r.label} aria-describedby={hintId} disabled={pending} onClick={() => update(r.key, !value)} />
              <span className="text-sm grow">
                {r.label}
                {r.hint && <span id={hintId} className="text-xs muted" style={{ display: "block", lineHeight: 1.5 }}>{r.hint}</span>}
              </span>
            </div>
          );
        })}
      </div>
    </Card>
  );
}
