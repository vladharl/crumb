"use client";

import { useState, type ReactNode } from "react";
import { useTransition } from "@/lib/use-save";
import { Btn } from "@crumb/ui";
import { Dialog } from "@/components/Dialog";
import { useToast } from "@/components/toast";
import { csvCell } from "@/lib/csv";
import { PERMISSIONS, type Permission } from "@/lib/permissions";
import { formatDate } from "@/lib/timefmt";
import type { MemberView, RoleView, TeamView } from "@/lib/team/types";
import { Info } from "../../insights/charts";
import s from "./team.module.css";

export const day = (iso: string) => formatDate(iso, { utc: true });
export const first = (name: string) => name.split(" ")[0]!;
export const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;
export const roleOf = (v: Pick<TeamView, "roles">, m: MemberView): RoleView => v.roles.find((r) => r.key === m.roleKey) ?? { key: m.roleKey, name: "Viewer", allow: [], custom: false };
export const extraFor = (m: MemberView, p: Permission) => m.extra.find((x) => x.perm === p);
export const has = (v: Pick<TeamView, "roles">, m: MemberView, p: Permission) => roleOf(v, m).allow.includes(p) || !!extraFor(m, p);
export const active = (v: Pick<TeamView, "members">) => v.members.filter((m) => !m.off);

/** Where someone's role came from. */
export function source(m: MemberView): string {
  if (m.group) return `Set by the group ${m.group}`;
  if (m.wasGroup) return `Set here, not by the group ${m.wasGroup}`;
  return m.invitedBy ? `Invited by ${m.invitedBy}` : "";
}

export const daysSince = (iso: string, now: string) => Math.floor((Date.parse(now) - Date.parse(iso)) / 86_400_000);
export function seen(m: MemberView, now: string): string {
  if (m.off) return m.endsAt && m.endsAt <= now ? `Access ended ${day(m.endsAt)}` : "Turned off";
  if (!m.seen) return m.pending ? "Invited, not joined yet" : "";
  const d = daysSince(m.seen, now);
  return `Signed in ${d < 1 ? "today" : d === 1 ? "yesterday" : `${d} days ago`}`;
}

/** Roles I can give this person: none with access that both of us lack. */
export const givable = (v: TeamView, m?: MemberView) =>
  v.roles.filter((r) => (r.key === "owner" ? v.iAmOwner : r.key === m?.roleKey || r.allow.every((p) => v.mine.includes(p) || (!!m && has(v, m, p)))));

export function PermName({ p }: { p: Permission }) {
  const d = PERMISSIONS.find((x) => x.key === p)!;
  return <span>{d.label}{"hint" in d && <Info label={`About ${d.label}`}>{d.hint}</Info>}</span>;
}

export function saveCsv(name: string, rows: string[][]) {
  const url = URL.createObjectURL(new Blob([rows.map((r) => r.map(csvCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type Out = { ok: boolean; error?: string };
/** Runs one change, keeps its error, and says when it worked. */
export function useRun() {
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  function run<T extends Out>(fn: () => Promise<T>, said?: string | null, after?: (r: T & { ok: true }) => void) {
    setError(null);
    start(async () => {
      try {
        const r = await fn();
        if (!r.ok) { setError(r.error ?? "That didn't work. Try again."); return; }
        after?.(r as T & { ok: true });
        if (said) toast.show({ message: said });
      } catch { setError("That didn't work. Try again."); }
    });
  }
  return { run, busy, error, setError };
}

export const Problem = ({ children }: { children: ReactNode }) => (children ? <p role="alert" className={s.problem}>{children}</p> : null);

export function Modal({ title, onClose, children, foot, error, wide }: { title: string; onClose: () => void; children: ReactNode; foot?: ReactNode; error?: string | null; wide?: boolean }) {
  return (
    <Dialog labelledBy="team-dialog" onClose={onClose} className={`sheet ${wide ? "wide" : ""}`} style={{ padding: 20 }}>
      <div className="col gap-4">
        <div className={s.modalHead}>
          <h2 id="team-dialog" className="serif text-lg">{title}</h2>
          <button type="button" className={s.close} aria-label="Close" onClick={onClose}>×</button>
        </div>
        {children}
        <Problem>{error}</Problem>
        {foot && <div className={s.foot}>{foot}</div>}
      </div>
    </Dialog>
  );
}
export const Cancel = ({ onClick, busy, children = "Cancel" }: { onClick: () => void; busy?: boolean; children?: ReactNode }) => <Btn onClick={onClick} disabled={busy}>{children}</Btn>;

/** A fact with its name on top. */
export const Fact = ({ name, children }: { name: ReactNode; children: ReactNode }) => (
  <div className={s.fact}><span>{name}</span><div>{children}</div></div>
);
