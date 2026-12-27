"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Btn, Dropdown, Field, Ic, Pill } from "@crumb/ui";
import { useConfirm } from "@/components/confirm";
import { useToast } from "@/components/toast";
import { errorMessage } from "@/lib/action-error";
import { FIELD_TYPES, hasOptions, type FieldDef } from "@/lib/custom-fields";
import type { CustomFieldEntity, CustomFieldType } from "@crumb/db";
import { createField, deleteField, moveField, updateField } from "./actions";

const typeLabel = (t: CustomFieldType) => FIELD_TYPES.find((x) => x.value === t)?.label ?? t;
const toLines = (s: string) => s.split("\n");

export function FieldsPanel({ entity, fields, canEdit }: { entity: CustomFieldEntity; fields: FieldDef[]; canEdit: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, start] = useTransition();
  const [editing, setEditing] = useState<string | null>(null);

  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, after?: () => void) => start(async () => {
    const r = await fn();
    if (!r.ok) { toast.show({ message: errorMessage(r.error), tone: "error" }); return; }
    after?.();
    router.refresh();
  });

  const remove = async (f: FieldDef) => {
    if (!(await confirm({
      title: `Delete “${f.label}”?`,
      body: `Its value is removed from every ${entity === "item" ? "request" : "customer"}. This can't be undone.`,
      confirmLabel: "Delete",
      destructive: true,
    }))) return;
    run(() => deleteField(f.id));
  };

  return (
    <div className="col gap-3">
      {fields.length === 0 && (
        <p className="text-sm muted" style={{ margin: 0 }}>
          {entity === "item" ? "No request fields yet. Try “Deal blocker” or “Competitor”." : "No customer fields yet. Try “Segment”, “Plan” or “Region”."}
        </p>
      )}
      {fields.map((f, i) => editing === f.id ? (
        <FieldForm
          key={f.id}
          entity={entity}
          initial={f}
          busy={busy}
          onCancel={() => setEditing(null)}
          onSave={(v) => run(() => updateField(f.id, { label: v.label, options: v.options }), () => setEditing(null))}
        />
      ) : (
        <div key={f.id} className="row between center" style={{ gap: 12, flexWrap: "wrap", border: "var(--border)", borderRadius: "var(--r-sm)", padding: "10px 12px" }}>
          <div className="col gap-1" style={{ flex: 1, minWidth: 200 }}>
            <span className="row gap-2 center">
              <span className="text-sm fw-med">{f.label}</span>
              <span className="text-xs muted">{typeLabel(f.type)}</span>
            </span>
            {hasOptions(f.type) && <span className="text-xs muted">{f.options.join(" · ")}</span>}
          </div>
          {canEdit && (
            <div className="row gap-1 center">
              <Btn sm variant="ghost" iconOnly aria-label={`Move ${f.label} up`} disabled={busy || i === 0} onClick={() => run(() => moveField(f.id, -1))}
                icon={<Ic.chevD style={{ width: 12, height: 12, transform: "rotate(180deg)" }} />} />
              <Btn sm variant="ghost" iconOnly aria-label={`Move ${f.label} down`} disabled={busy || i === fields.length - 1} onClick={() => run(() => moveField(f.id, 1))}
                icon={<Ic.chevD style={{ width: 12, height: 12 }} />} />
              <Btn sm variant="ghost" disabled={busy} onClick={() => setEditing(f.id)}>Edit</Btn>
              <Btn sm variant="ghost" disabled={busy} onClick={() => remove(f)}>Delete</Btn>
            </div>
          )}
        </div>
      ))}
      {canEdit && editing !== "new" && (
        <div>
          <Btn sm variant="primary" icon={<Ic.plus style={{ width: 11, height: 11 }} />} onClick={() => setEditing("new")}>Add field</Btn>
        </div>
      )}
      {canEdit && editing === "new" && (
        <FieldForm
          entity={entity}
          busy={busy}
          onCancel={() => setEditing(null)}
          onSave={(v) => run(() => createField({ entity, ...v }), () => setEditing(null))}
        />
      )}
    </div>
  );
}

function FieldForm({ entity, initial, busy, onSave, onCancel }: {
  entity: CustomFieldEntity;
  initial?: FieldDef;
  busy: boolean;
  onSave: (v: { label: string; type: CustomFieldType; options: string[] }) => void;
  onCancel: () => void;
}) {
  const [label, setLabel] = useState(initial?.label ?? "");
  const [type, setType] = useState<CustomFieldType>(initial?.type ?? "select");
  const [choices, setChoices] = useState((initial?.options ?? []).join("\n"));
  const editingType = !initial;
  return (
    <div className="col gap-3" style={{ border: "var(--border)", borderRadius: "var(--r-sm)", padding: "12px 14px", background: "var(--bone-2)" }}>
      <div className="row gap-3" style={{ flexWrap: "wrap" }}>
        <div style={{ flex: 2, minWidth: 200 }}>
          <Field label="Name">
            <input className="input" value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)}
              placeholder={entity === "item" ? "Deal blocker" : "Segment"} autoFocus />
          </Field>
        </div>
        <div style={{ flex: 1, minWidth: 160 }}>
          <Field label="Type">
            {editingType ? (
              <Dropdown ariaLabel="Type" value={type} options={FIELD_TYPES} onChange={(v) => setType(v as CustomFieldType)} />
            ) : (
              <span className="text-sm" style={{ lineHeight: "36px" }}>{typeLabel(type)}</span>
            )}
          </Field>
        </div>
      </div>
      {hasOptions(type) && (
        <Field label="Choices" help="One per line.">
          <textarea className="input" rows={4} value={choices} onChange={(e) => setChoices(e.target.value)}
            placeholder={entity === "item" ? "Yes\nNo" : "Enterprise\nMid-market\nSMB"} />
        </Field>
      )}
      <div className="row gap-2">
        <Btn sm variant="primary" disabled={busy || !label.trim()} onClick={() => onSave({ label, type, options: toLines(choices) })}>
          {initial ? "Save" : "Add field"}
        </Btn>
        <Btn sm variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Btn>
      </div>
    </div>
  );
}
