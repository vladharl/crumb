"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { Dropdown } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { notifyUntoldOne, notifyUntoldAll, setReplyTarget, makeInitiativeFromTopic } from "./actions";
import s from "./insights.module.css";

const WHY: Record<string, string> = {
  no_email: "The customer has no email on file.",
  source: "This request came in through another tool, and Crumb doesn't email those customers. An admin can change that in Settings.",
  unsubscribed: "The customer turned off status emails.",
  muted: "The customer muted status emails.",
  not_configured: "Email isn't set up on this server yet.",
  not_delivered: "The email provider didn't accept the email.",
  already_told: "They were already told.",
};

/** "Notify" on one untold request: sends the outcome email they never got. */
export function NotifyButton({ shortId, canManage }: { shortId: string; canManage: boolean }) {
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const toast = useToast();
  const router = useRouter();
  if (!canManage) return null;
  return (
    <button type="button" className="btn sm" disabled={state !== "idle"} aria-busy={state === "busy"}
      onClick={async () => {
        setState("busy");
        const r = await notifyUntoldOne(shortId);
        if (r.ok && r.emailed) { setState("done"); toast.show({ message: `Told ${r.emailed} ${r.emailed === 1 ? "person" : "people"} about ${shortId}` }); router.refresh(); }
        else { setState("idle"); toast.show({ message: r.ok ? WHY[r.reason ?? ""] ?? "No email went out." : "Couldn't send it.", tone: "error" }); }
      }}>
      {state === "done" ? "Sent" : "Notify"}
    </button>
  );
}

export function NotifyAllButton({ query, n, canManage }: { query: string; n: number; canManage: boolean }) {
  const [pending, start] = useTransition();
  const toast = useToast();
  const router = useRouter();
  if (!canManage || n < 2) return null;
  return (
    <button type="button" className={s.linkBtn} disabled={pending} aria-busy={pending}
      onClick={() => start(async () => {
        const r = await notifyUntoldAll(query);
        if (r.ok) toast.show({ message: `Emailed ${r.emailed} ${r.emailed === 1 ? "person" : "people"}${r.skipped ? `. ${r.skipped} ${r.skipped === 1 ? "request" : "requests"} had no one to email.` : "."}` });
        else toast.show({ message: "Couldn't send them.", tone: "error" });
        router.refresh();
      })}>
      Notify all {n}
    </button>
  );
}

const TARGETS = [1, 4, 8, 24, 48, 72];

/** The first-reply target, as a dropdown (admins and PMs). */
export function TargetPicker({ hours, canManage }: { hours: number; canManage: boolean }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const label = (h: number) => (h < 24 ? `${h}h` : `${h / 24}d`);
  if (!canManage) return <span className="fw-med">{label(hours)}</span>;
  return (
    <Dropdown
      size="sm"
      ariaLabel="First-reply target"
      value={String(hours)}
      disabled={pending}
      options={TARGETS.map(h => ({ value: String(h), label: label(h) }))}
      onChange={v => start(async () => { await setReplyTarget(Number(v)); router.refresh(); })}
      buttonStyle={{ width: "auto" }}
    />
  );
}

/** "Make initiative" on an emerging topic: creates it and moves the topic's requests into it. */
export function MakeInitiative({ name, shortIds, canManage }: { name: string; shortIds: string[]; canManage: boolean }) {
  const [made, setMade] = useState<{ id: string; shortId: string } | null>(null);
  const [pending, start] = useTransition();
  const toast = useToast();
  if (!canManage) return null;
  if (made) return <Link className="btn sm" href={`/initiatives/${made.id}`}>Open {made.shortId}</Link>;
  return (
    <button type="button" className="btn sm" disabled={pending} aria-busy={pending}
      onClick={() => start(async () => {
        const r = await makeInitiativeFromTopic({ name, shortIds });
        if (r.ok) { setMade({ id: r.id, shortId: r.shortId }); toast.show({ message: `Made roadmap item ${r.shortId} with ${shortIds.length === 1 ? "1 request" : `${shortIds.length} requests`}` }); }
        else toast.show({ message: "Couldn't make the roadmap item.", tone: "error" });
      })}>
      Make roadmap item
    </button>
  );
}
