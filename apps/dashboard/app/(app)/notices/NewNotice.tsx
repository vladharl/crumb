"use client";

import { useEffect, useRef, useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Card, CardHead, Dropdown, Field, statusLabel } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { errorMessage } from "@/lib/action-error";
import { LANG_NAMES, type CustomerLang } from "@/lib/email/customer-i18n";
import { CHANNEL_NAMES, NOTICE_STATUSES, SKIP_TEXT, type NoticeChannel, type NoticeStart, type SkipReason } from "@/lib/notices/core";
import type { NoticePreview } from "@/lib/notices/db";
import { checkNotice, sendNotice } from "./actions";
import s from "./notices.module.css";

type Req = { id: string; label: string; status: string; asked: number };

const AUDIENCE_OPTIONS = [
  { value: "requesters", label: "Everyone who asked" },
  { value: "accounts", label: "Everyone at their companies" },
];

/** "New message": pick a request, who hears, and how; check the count, then send. */
export function NewNotice({ open: open0, startItem, start: ahead, requests, channels }: {
  open: boolean; startItem: string | null; start: NoticeStart; requests: Req[]; channels: NoticeChannel[];
}) {
  const [open, setOpen] = useState(open0);
  const [itemId, setItemId] = useState<string | null>(startItem);
  const [status, setStatus] = useState<string>(ahead.status ?? "shipped");
  const [audience, setAudience] = useState<string>(ahead.audience ?? "requesters");
  const [channel, setChannel] = useState<NoticeChannel>(ahead.channel ?? "email");
  const [message, setMessage] = useState(ahead.message ?? "");
  const [preview, setPreview] = useState<NoticePreview | null>(null);
  const [busy, start] = useTransition();
  const toast = useToast();
  const router = useRouter();

  // The status the request reads now, when a notice can carry it. One the link
  // named stays until another request is picked.
  const named = useRef(ahead.status ? startItem : null);
  useEffect(() => {
    if (named.current && named.current === itemId) return;
    named.current = null;
    const r = requests.find(x => x.id === itemId);
    if (r && (NOTICE_STATUSES as readonly string[]).includes(r.status)) setStatus(r.status);
  }, [itemId, requests]);

  // Any change makes the count stale.
  useEffect(() => { setPreview(null); }, [itemId, audience, channel]);

  if (!open) return <Btn sm variant="primary" onClick={() => setOpen(true)}>New message</Btn>;

  const check = () => start(async () => {
    if (!itemId) return;
    const r = await checkNotice({ itemId, audience, channel }).catch(() => null);
    if (r?.ok) setPreview(r.preview);
    else toast.show({ message: errorMessage(r?.error), tone: "error" });
  });

  const send = () => start(async () => {
    if (!itemId) return;
    const r = await sendNotice({ itemId, toStatus: status, audience, channel, message }).catch(() => null);
    if (!r?.ok) { toast.show({ message: errorMessage(r?.error), tone: "error" }); return; }
    toast.show({ message: `Queued for ${r.queued.toLocaleString("en-US")} ${r.queued === 1 ? "person" : "people"}.` });
    setOpen(false);
    setPreview(null);
    setMessage("");
    router.refresh();
  });

  const skipped = preview ? Object.entries(preview.skipped) as Array<[SkipReason, number]> : [];
  const langs = preview ? (Object.entries(preview.langs) as Array<[CustomerLang, number]>).sort((a, b) => b[1] - a[1]) : [];

  return (
    <Card style={{ width: "100%" }}>
      <CardHead title="New message" />
      <div className="card-body">
        <div className={s.form}>
          <Field label="Request">
            <Dropdown searchable value={itemId} onChange={setItemId} placeholder="Pick a request" ariaLabel="Request"
              options={requests.map(r => ({ value: r.id, label: r.label, hint: r.asked > 1 ? `${r.asked} asked` : undefined }))} />
          </Field>
          <div className={s.grid2}>
            <Field label="Tell them it's">
              <Dropdown value={status} onChange={setStatus} ariaLabel="Status"
                options={NOTICE_STATUSES.map(v => ({ value: v, label: statusLabel(v) }))} />
            </Field>
            <Field label="Who">
              <Dropdown value={audience} onChange={setAudience} ariaLabel="Who" options={AUDIENCE_OPTIONS} />
            </Field>
            <Field label="Send with">
              <Dropdown value={channel} onChange={v => setChannel(v as NoticeChannel)} ariaLabel="Send with"
                options={(["email", "braze", "sfmc"] as NoticeChannel[]).map(c => ({
                  value: c, label: CHANNEL_NAMES[c], disabled: !channels.includes(c), hint: channels.includes(c) ? undefined : "Not set up",
                }))} />
            </Field>
          </div>
          <Field label="Message (optional)" help="Shown under the status line. Not translated.">
            <textarea className={s.textarea} value={message} onChange={e => setMessage(e.target.value)} maxLength={2000} />
          </Field>
          {preview && (
            <div className={s.preview} aria-live="polite">
              <span className={s.previewBig}>{preview.willSend.toLocaleString("en-US")} {preview.willSend === 1 ? "person" : "people"} will get it</span>
              {langs.length > 0 && <span>{langs.map(([l, n]) => `${LANG_NAMES[l]} ${n.toLocaleString("en-US")}`).join(" · ")}</span>}
              {skipped.length > 0 && (
                <span className="muted">Skipped: {skipped.map(([r, n]) => `${SKIP_TEXT[r]} (${n})`).join(", ")}</span>
              )}
            </div>
          )}
          <div className={s.actions}>
            {preview
              ? <Btn variant="primary" onClick={send} disabled={busy || !preview.willSend}>Send to {preview.willSend.toLocaleString("en-US")}</Btn>
              : <Btn variant="primary" onClick={check} disabled={busy || !itemId}>Check who gets it</Btn>}
            <Btn variant="ghost" onClick={() => { setOpen(false); setPreview(null); }} disabled={busy}>Cancel</Btn>
          </div>
        </div>
      </div>
    </Card>
  );
}
