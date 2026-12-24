"use client";

import { useEffect, useRef, useState } from "react";
import { Btn, Switch } from "@crumb/ui";
import { useConfirm } from "@/components/confirm";
import { EVERYONE, GROUPS, PERMISSIONS, type Permission } from "@/lib/permissions";
import type { RoleView, TeamView } from "@/lib/team/types";
import { deleteRole, saveRole } from "./actions";
import { reached, SaveRoleDialog, type RoleChange } from "./dialogs";
import { active, has, people, PermName, Problem, saveCsv, useRun } from "./parts";
import type { OpenDialog } from "./TeamView";
import s from "./team.module.css";

/** Every permission by every role, and who has it. `editing`: the one role with switches. */
export function RolesTab({ view, open, editing, onStop }: { view: TeamView; open: OpenDialog; editing: string | null; onStop: () => void }) {
  const confirm = useConfirm();
  const { run, busy, error, setError } = useRun();
  const role = view.roles.find((r) => r.key === editing);
  const [allow, setAllow] = useState<Set<Permission>>(() => new Set(role?.allow));
  const [saving, setSaving] = useState(false);
  const team = active(view);
  const count = (r: RoleView) => team.filter((m) => m.roleKey === r.key).length;
  const changes: RoleChange[] = role ? PERMISSIONS.filter((p) => role.allow.includes(p.key) !== allow.has(p.key)).map((p) => ({ perm: p.key, on: allow.has(p.key) })) : [];
  const touched = role ? new Set(changes.flatMap((c) => reached(view, role, c.perm).map((m) => m.id))).size : 0;
  // On a phone the column can be off to the side.
  const column = useRef<HTMLTableCellElement>(null);
  useEffect(() => { column.current?.scrollIntoView({ inline: "center", block: "nearest" }); }, []);
  const set = (p: Permission, on: boolean) => setAllow((a) => { const n = new Set(a); if (on) n.add(p); else n.delete(p); return n; });

  const csv = () => saveCsv("roles.csv", [
    ["Permission", ...view.roles.map((r) => r.name), "Who has it"],
    ...PERMISSIONS.map((p) => [p.label, ...view.roles.map((r) => r.allow.includes(p.key) ? "Yes" : "No"), team.filter((m) => has(view, m, p.key)).map((m) => m.name).join("; ")]),
  ]);

  const share = `${70 / (view.roles.length + 1)}%`;

  return (
    <>
      <div className={`card ${s.card} ${s.scroll}`}>
        <table className={s.grid}>
          <thead>
            <tr>
              <th><span className="text-xs muted">Everyone can {EVERYONE}</span></th>
              {view.roles.map((r) => (
                <th key={r.key} ref={r.key === editing ? column : undefined} scope="col" style={{ width: share }} className={r.key === editing ? s.now : ""}>
                  {r.name}<br /><span className={`text-xs muted ${s.count}`}>{r.key === editing ? "Editing" : people(count(r))}</span>
                </th>
              ))}
              <th scope="col" style={{ width: share }}>Who has it</th>
            </tr>
          </thead>
          {GROUPS.map((g, i) => (
            <tbody key={g}>
              <tr className={s.groupRow}><th scope="rowgroup" colSpan={view.roles.length + 2}><span>{g}</span></th></tr>
              {PERMISSIONS.filter((p) => p.group === i).map((p) => {
                const holders = team.filter((m) => has(view, m, p.key));
                return (
                  <tr key={p.key}>
                    <th scope="row"><PermName p={p.key} /></th>
                    {view.roles.map((r) => {
                      const on = r.key === editing ? allow.has(p.key) : r.allow.includes(p.key);
                      if (r.key === editing) {
                        const was = r.allow.includes(p.key);
                        return <td key={r.key} className={`${s.now} ${was !== on ? s.changed : ""}`}><Switch on={on} disabled={busy || (!was && !view.mine.includes(p.key))} label={`${r.name}, ${p.label}`} onClick={() => set(p.key, !on)} /></td>;
                      }
                      return <td key={r.key} className={on ? s.yes : s.nope}><span role="img" aria-label={on ? "Yes" : "No"}>{on ? "✓" : "–"}</span></td>;
                    })}
                    <td>
                      <button type="button" className={s.link} onClick={() => open({ d: "who", p: p.key })}>{people(holders.length)}</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      </div>
      {!role && <div><Btn sm onClick={csv}>Download table</Btn></div>}
      {role && (
        <div className={s.save}>
          <span className={s.grow}>{changes.length ? `${changes.length} ${changes.length === 1 ? "change" : "changes"} to ${role.name} · ${people(touched)}` : `Editing ${role.name}`}{!saving && <Problem>{error}</Problem>}</span>
          {role.custom && <Btn disabled={busy || count(role) > 0 || view.members.some((m) => m.roleKey === role.key)} title={count(role) ? "Give its people another role first" : undefined} onClick={async () => {
            if (await confirm({ title: `Delete ${role.name}?`, body: "Nobody has this role.", confirmLabel: "Delete", destructive: true })) run(() => deleteRole(role.key), `${role.name} deleted`, onStop);
          }}>Delete role</Btn>}
          <Btn disabled={busy} onClick={onStop}>{changes.length ? "Discard" : "Close"}</Btn>
          {changes.length > 0 && <Btn variant="primary" disabled={busy} onClick={() => setSaving(true)}>Review</Btn>}
        </div>
      )}
      {role && saving && changes.length > 0 && <SaveRoleDialog view={view} role={role} changes={changes} busy={busy} error={error} onClose={() => { setSaving(false); setError(null); }}
        onSave={() => run(() => saveRole(role.key, [...allow]), "Saved", onStop)} />}
    </>
  );
}
