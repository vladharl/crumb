"use client";

import Link from "next/link";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Btn, Pill, StatusPill, type Status } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { useConfirm } from "@/components/confirm";
import { useAutoRefresh } from "@/components/fresh";
import { errorMessage } from "@/lib/action-error";
import { LANG_NAMES, type CustomerLang } from "@/lib/email/customer-i18n";
import { CHANNEL_NAMES, type NoticeChannel } from "@/lib/notices/core";
import { stopNotice } from "./actions";
import s from "./notices.module.css";

type N = {
  id: string; shortId: string; title: string; toStatus: string; audience: string; channel: string; state: string;
  total: number; sent: number; skipped: number; failed: number; lastError: string | null; createdAt: string; by: string | null;
};

const STATE: Record<string, { label: string; variant?: string }> = {
  queued: { label: "Queued" },
  sending: { label: "Sending", variant: "accent" },
  done: { label: "Done", variant: "green" },
  cancelled: { label: "Stopped", variant: "rust" },
};

const fmt = (n: number) => n.toLocaleString("en-US");
const pct = (n: number, d: number) => (d ? `${(100 * n) / d}%` : "0%");

export function NoticeRow({ n, langs, canManage }: { n: N; langs: Array<{ lang: string; n: number }>; canManage: boolean }) {
  const [busy, start] = useTransition();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const left = Math.max(0, n.total - n.sent - n.skipped - n.failed);
  const st = STATE[n.state] ?? { label: n.state };
  const open = n.state === "queued" || n.state === "sending";
  // Follow a notice that is going out.
  useAutoRefresh(open, 5_000);
  const when = new Date(n.createdAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

  const stop = async () => {
    if (!(await confirm({ title: "Stop this message?", body: `${fmt(left)} people won't get it.`, confirmLabel: "Stop", destructive: true }))) return;
    start(async () => {
      const r = await stopNotice(n.id).catch(() => null);
      if (!r?.ok) toast.show({ message: errorMessage(r?.error), tone: "error" });
      router.refresh();
    });
  };

  return (
    <div className={s.row}>
      <div className="col gap-1" style={{ minWidth: 0 }}>
        <span className={s.title}>
          <StatusPill status={n.toStatus as Status} />
          <Link href={`/thread/${n.shortId}`} className="fw-med truncate">{n.title}</Link>
        </span>
        <span className={s.meta}>
          {n.shortId} · {n.audience === "accounts" ? "Everyone at their companies" : "Everyone who asked"} · {CHANNEL_NAMES[n.channel as NoticeChannel] ?? n.channel} · {when}{n.by ? ` · ${n.by}` : ""}
        </span>
      </div>
      <div className={s.side}>
        <Pill variant={st.variant}>{st.label}</Pill>
        {open && canManage && <Btn sm variant="ghost" onClick={stop} disabled={busy}>Stop</Btn>}
      </div>
      <div className={s.bar} role="img" aria-label={`${fmt(n.sent)} of ${fmt(n.total)} sent`}>
        <span className={s.barSent} style={{ width: pct(n.sent, n.total) }} />
        <span className={s.barFailed} style={{ width: pct(n.failed, n.total) }} />
        <span className={s.barSkipped} style={{ width: pct(n.skipped, n.total) }} />
      </div>
      <div className={s.counts}>
        <span>{fmt(n.sent)} sent</span>
        {left > 0 && open && <span>{fmt(left)} to go</span>}
        {n.skipped > 0 && <span>{fmt(n.skipped)} skipped</span>}
        {n.failed > 0 && <span>{fmt(n.failed)} failed</span>}
        {langs.length > 0 && <span>{langs.map(l => `${LANG_NAMES[l.lang as CustomerLang] ?? l.lang} ${fmt(l.n)}`).join(" · ")}</span>}
      </div>
      {n.lastError && n.failed > 0 && <div className={s.err}>{n.lastError}</div>}
    </div>
  );
}
