"use client";

import { useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Btn, Pill } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { reorderRules } from "./actions";
import s from "./automation.module.css";

export type RuleRow = { id: string; when: string; to: string; sub: string; n: number; enabled: boolean };

/** The rules, top to bottom, and where everything else ends up. */
export function RuleList({ rows, left, canEdit }: { rows: RuleRow[]; left: number; canEdit: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, start] = useTransition();
  const move = (i: number, d: -1 | 1) => start(async () => {
    const ids = rows.map(r => r.id);
    [ids[i], ids[i + d]] = [ids[i + d]!, ids[i]!];
    const r = await reorderRules(ids);
    toast.show(r.ok ? { message: "Order saved" } : { message: r.error, tone: "error" });
    if (r.ok) router.refresh();
  });
  return (
    <>
      {rows.map((r, i) => (
        <div key={r.id} className={`${s.rule} ${r.enabled ? "" : s.ruleOff}`}>
          <span>
            {canEdit ? <Link href={`/automation/rules/${r.id}`} className={s.ruleWhen}>{r.when}</Link> : <span className={s.ruleWhen}>{r.when}</span>}
            {!r.enabled && <> <Pill>Off</Pill></>}
          </span>
          <span className={s.arrow} aria-hidden="true">→</span>
          <span className={s.ruleTo}><b>{r.to}</b>{r.sub && <span className="text-xs muted">{r.sub}</span>}</span>
          <span className={s.count}>{r.n}</span>
          <span className={s.move}>
            {canEdit && rows.length > 1 && (
              <>
                <Btn sm variant="ghost" aria-label={`Move up: ${r.when}`} disabled={busy || i === 0} onClick={() => move(i, -1)}>↑</Btn>
                <Btn sm variant="ghost" aria-label={`Move down: ${r.when}`} disabled={busy || i === rows.length - 1} onClick={() => move(i, 1)}>↓</Btn>
              </>
            )}
          </span>
        </div>
      ))}
      <div className={s.rule}>
        <span className="text-sm muted">{rows.length ? "Everything else" : "Every new request"}</span>
        <span className={s.arrow} aria-hidden="true">→</span>
        <span className="text-sm muted">Inbox, nobody yet</span>
        <span className={s.count}>{left}</span>
        <span className={s.move} />
      </div>
    </>
  );
}
