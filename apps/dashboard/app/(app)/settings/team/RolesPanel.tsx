"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Btn, Dropdown, Field, Ic, Switch } from "@crumb/ui";
import { useConfirm } from "@/components/confirm";
import { BASE_ROLES, DENIABLE } from "@/lib/permissions";
import { createRole, deleteRole, updateRole } from "./role-actions";

type Role = { id: string; name: string; baseRole: string; deny: string[]; members: number };

const baseLabel = (b: string) => BASE_ROLES.find(r => r.value === b)?.label ?? b;

/**
 * Custom roles: each starts from Admin, PM or Viewer and switches off what
 * that role may not do (see ARR, export, import). Assign one to a teammate
 * from the Role menu above.
 */
export function RolesPanel({ roles, canEdit }: { roles: Role[]; canEdit: boolean }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();

  function run(fn: () => Promise<{ ok: boolean; error?: string }>, after?: () => void) {
    setError(null);
    start(async () => {
      const r = await fn();
      if (!r.ok) { setError(r.error ?? "That didn't work."); return; }
      after?.();
      router.refresh();
    });
  }

  return (
    <div className="col" style={{ gap: 10 }}>
      {roles.length === 0 && editing !== "new" && (
        <p className="text-sm muted" style={{ margin: 0 }}>
          Start from Admin, PM or Viewer and switch off what the role may not do, such as seeing ARR.
        </p>
      )}
      {roles.map(r => editing === r.id ? (
        <RoleForm key={r.id} initial={r} busy={busy} onCancel={() => setEditing(null)}
          onSave={v => run(() => updateRole(r.id, v), () => setEditing(null))} />
      ) : (
        <div key={r.id} className="row" style={{ gap: 12, alignItems: "center", padding: "10px 12px", border: "1px solid var(--line, #e7e6e1)", borderRadius: 12 }}>
          <div className="col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
            <span className="fw-med">{r.name}</span>
            <span className="text-xs muted">
              {baseLabel(r.baseRole)}
              {r.deny.length > 0 && <> · can&apos;t {DENIABLE.filter(d => r.deny.includes(d.key)).map(d => d.label.replace(/^\w/, c => c.toLowerCase())).join(", ")}</>}
              {" · "}{r.members} {r.members === 1 ? "member" : "members"}
            </span>
          </div>
          {canEdit && (
            <>
              <Btn sm variant="ghost" disabled={busy} onClick={() => setEditing(r.id)}>Edit</Btn>
              <Btn sm variant="ghost" disabled={busy} onClick={async () => {
                if (!(await confirm({
                  title: `Delete ${r.name}?`,
                  body: r.members ? `${r.members} ${r.members === 1 ? "member keeps" : "members keep"} ${baseLabel(r.baseRole)} access, with nothing switched off.` : "No one has this role.",
                  confirmLabel: "Delete", destructive: true,
                }))) return;
                run(() => deleteRole(r.id));
              }}>Delete</Btn>
            </>
          )}
        </div>
      ))}
      {editing === "new" && (
        <RoleForm busy={busy} onCancel={() => setEditing(null)} onSave={v => run(() => createRole(v), () => setEditing(null))} />
      )}
      {error && <p className="text-sm" role="alert" style={{ margin: 0, color: "var(--err-text)" }}>{error}</p>}
      {canEdit && editing === null && (
        <div><Btn sm variant="primary" icon={<Ic.plus style={{ width: 11, height: 11 }} />} onClick={() => setEditing("new")}>Add role</Btn></div>
      )}
    </div>
  );
}

function RoleForm({ initial, busy, onSave, onCancel }: {
  initial?: Role;
  busy: boolean;
  onSave: (v: { name: string; baseRole: string; deny: string[] }) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [baseRole, setBaseRole] = useState(initial?.baseRole ?? "pm");
  const [deny, setDeny] = useState<string[]>(initial?.deny ?? []);
  const toggle = (k: string) => setDeny(d => (d.includes(k) ? d.filter(x => x !== k) : [...d, k]));
  return (
    <div className="col" style={{ gap: 12, padding: 14, borderRadius: 12, background: "var(--surface-2, #f4f4f1)" }}>
      <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
        <div style={{ flex: 2, minWidth: 200 }}>
          <Field label="Name">
            <input className="input" aria-label="Role name" value={name} maxLength={60} autoFocus placeholder="Support lead" onChange={e => setName(e.target.value)} />
          </Field>
        </div>
        <div style={{ flex: 1, minWidth: 160 }}>
          <Field label="Starts from">
            <Dropdown ariaLabel="Starts from" value={baseRole} options={BASE_ROLES.map(r => ({ value: r.value, label: r.label }))} onChange={setBaseRole} />
          </Field>
        </div>
      </div>
      <div className="col" style={{ gap: 8 }}>
        <span className="eyebrow">Allowed</span>
        {DENIABLE.map(d => (
          <label key={d.key} className="row" style={{ gap: 10, alignItems: "center" }}>
            <Switch on={!deny.includes(d.key)} onClick={() => toggle(d.key)} />
            <span className="col" style={{ gap: 0 }}>
              <span className="text-sm">{d.label}</span>
              <span className="text-xs muted">{d.hint}</span>
            </span>
          </label>
        ))}
      </div>
      <div className="row" style={{ gap: 8 }}>
        <Btn sm variant="primary" disabled={busy || !name.trim()} onClick={() => onSave({ name, baseRole, deny })}>{initial ? "Save" : "Add role"}</Btn>
        <Btn sm variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Btn>
      </div>
    </div>
  );
}
