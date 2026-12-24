"use client";

import { useState } from "react";
import { Btn } from "@crumb/ui";
import { useConfirm } from "@/components/confirm";
import { GROUPS, PERMISSIONS, permWord, type Permission } from "@/lib/permissions";
import type { RoleView, TeamView } from "@/lib/team/types";
import { deleteRole, saveRole } from "./actions";
import { PermControl, reached, SaveRoleDialog, type RoleChange } from "./dialogs";
import { active, day, extraFor, has, people, PermName, Problem, saveCsv, useRun } from "./parts";
import type { OpenDialog } from "./TeamView";
import s from "./team.module.css";

/** Every permission by every role, and who has it. One role is edited at a time. */
export function RolesTab({ view, open }: { view: TeamView; open: OpenDialog }) {
  const confirm = useConfirm();
  const { run, busy, error, setError } = useRun();
  const [editing, setEditing] = useState<string | null>(null);
  const [allow, setAllow] = useState<Set<Permission>>(new Set());
  const [saving, setSaving] = useState(false);
  const team = active(view);
  const myRole = view.members.find((m) => m.id === view.me)?.roleKey;
  const count = (r: RoleView) => team.filter((m) => m.roleKey === r.key).length;
  const role = view.roles.find((r) => r.key === editing);
  const changes: RoleChange[] = role ? PERMISSIONS.filter((p) => role.allow.includes(p.key) !== allow.has(p.key)).map((p) => ({ perm: p.key, on: allow.has(p.key) })) : [];
  const touched = role ? new Set(changes.flatMap((c) => reached(view, role, c.perm).map((m) => m.id))).size : 0;
  const stop = () => { setEditing(null); setSaving(false); setError(null); };
  const set = (p: Permission, on: boolean) => setAllow((a) => { const n = new Set(a); if (on) n.add(p); else n.delete(p); return n; });

  const csv = () => saveCsv("roles.csv", [
    ["Permission", ...view.roles.map((r) => r.name), "Who has it"],
    ...PERMISSIONS.map((p) => [p.label, ...view.roles.map((r) => permWord(p.key, r.allow.includes(p.key))), team.filter((m) => has(view, m, p.key)).map((m) => m.name).join("; ")]),
  ]);

  return (
    <>
      <div className={`card ${s.card} ${s.scroll}`}>
        <table className={s.grid}>
          <thead>
            <tr>
              <th><span className="text-xs muted">Everyone can see requests, roadmap, customers and reports</span></th>
              {view.roles.map((r) => (
                <th key={r.key} scope="col" className={r.key === editing ? s.now : ""}>
                  {r.name}<br /><span className="text-xs muted">{people(count(r))}</span><br />
                  {r.key === editing ? <span className="text-xs muted">Editing</span>
                    : r.key !== "owner" && !view.readOnly && r.key !== myRole && !changes.length
                      ? <Btn sm onClick={(e) => { setEditing(r.key); setAllow(new Set(r.allow)); setError(null); e.currentTarget.closest("th")?.scrollIntoView({ inline: "center", block: "nearest" }); }} aria-label={`Edit ${r.name}`}>Edit</Btn> : null}
                </th>
              ))}
              <th scope="col">Who has it</th>
            </tr>
          </thead>
          {GROUPS.map((g, i) => (
            <tbody key={g}>
              <tr className={s.groupRow}><th scope="rowgroup" colSpan={view.roles.length + 2}><span>{g}</span></th></tr>
              {PERMISSIONS.filter((p) => p.group === i).map((p) => {
                const holders = team.filter((m) => has(view, m, p.key));
                const added = holders.filter((m) => extraFor(m, p.key));
                const level = "level" in p;
                return (
                  <tr key={p.key}>
                    <th scope="row"><PermName p={p.key} /></th>
                    {view.roles.map((r) => {
                      const on = r.key === editing ? allow.has(p.key) : r.allow.includes(p.key);
                      if (r.key === editing) {
                        const was = r.allow.includes(p.key);
                        return <td key={r.key} className={`${s.now} ${was !== on ? s.changed : ""}`}><PermControl p={p.key} on={on} disabled={busy || (!was && !view.mine.includes(p.key))} label={`${r.name}, ${p.label}`} onChange={(v) => set(p.key, v)} /></td>;
                      }
                      return <td key={r.key} className={on ? s.yes : s.nope}>{level ? permWord(p.key, on) : <span role="img" aria-label={on ? "Yes" : "No"}>{on ? "✓" : "–"}</span>}</td>;
                    })}
                    <td className={s.holders}>
                      <button type="button" className={s.link} onClick={() => open({ d: "who", p: p.key })}>{level ? `${holders.length} edit` : people(holders.length)}</button>
                      {added.map((m) => <span key={m.id} className="text-xs muted">including {m.name}{extraFor(m, p.key)!.until ? ` until ${day(extraFor(m, p.key)!.until!)}` : ""}</span>)}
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
            if (await confirm({ title: `Delete ${role.name}?`, body: "Nobody has this role.", confirmLabel: "Delete", destructive: true })) run(() => deleteRole(role.key), `${role.name} deleted`, stop);
          }}>Delete role</Btn>}
          <Btn disabled={busy} onClick={stop}>{changes.length ? "Discard" : "Close"}</Btn>
          {changes.length > 0 && <Btn variant="primary" disabled={busy} onClick={() => setSaving(true)}>Review</Btn>}
        </div>
      )}
      {role && saving && changes.length > 0 && <SaveRoleDialog view={view} role={role} changes={changes} busy={busy} error={error} onClose={() => { setSaving(false); setError(null); }}
        onSave={() => run(() => saveRole(role.key, [...allow]), "Saved", stop)} />}
    </>
  );
}
