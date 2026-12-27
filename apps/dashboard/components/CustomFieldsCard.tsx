"use client";

import { useEffect, useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Card, CardHead, Dropdown, Ic, Pill } from "@crumb/ui";
import type { CustomValue, CustomValues } from "@crumb/db";
import { useToast } from "@/components/toast";
import { errorMessage } from "@/lib/action-error";
import { displayValue, type FieldDef } from "@/lib/custom-fields";
import { setCustomValue } from "@/app/(app)/field-values-actions";

const CLEAR = "__clear";

// The workspace's own fields on a request or an account, edited in place.
// Each control saves on its own: a pick saves at once, typed text on blur or
// Enter. Hidden when the workspace has no fields for this entity, except for
// admins, who get a pointer to set some up.
export function CustomFieldsCard({
  entity, target, fields, values, canEdit, isAdmin,
}: {
  entity: "item" | "account";
  target: string;
  fields: FieldDef[];
  values: CustomValues;
  canEdit: boolean;
  isAdmin: boolean;
}) {
  if (!fields.length) {
    if (!isAdmin) return null;
    return (
      <Card>
        <CardHead title="Fields" />
        <div className="card-body">
          <Link href="/settings/fields" className="text-sm">Add fields</Link>
        </div>
      </Card>
    );
  }
  return (
    <Card>
      <CardHead title="Fields" after={isAdmin ? <Link href="/settings/fields" className="text-xs">Edit fields</Link> : null} />
      <div className="card-body col gap-3">
        {fields.map((f) => (
          <div key={f.id} className="col gap-1">
            <span className="eyebrow">{f.label}</span>
            {canEdit
              ? <FieldControl entity={entity} target={target} field={f} value={values[f.id]} />
              : <span className="text-sm">{displayValue(f, values[f.id]) || <span className="muted">Not set</span>}</span>}
          </div>
        ))}
      </div>
    </Card>
  );
}

function FieldControl({ entity, target, field, value }: {
  entity: "item" | "account"; target: string; field: FieldDef; value: CustomValue | undefined;
}) {
  const router = useRouter();
  const toast = useToast();
  const [busy, start] = useTransition();

  const save = (v: unknown) => start(async () => {
    const r = await setCustomValue(entity, target, field.id, v);
    if (!r.ok) { toast.show({ message: errorMessage(r.error), tone: "error" }); return; }
    router.refresh();
  });

  if (field.type === "select") {
    const current = typeof value === "string" ? value : null;
    return (
      <Dropdown
        ariaLabel={field.label}
        placeholder="Not set"
        value={current}
        disabled={busy}
        searchable={field.options.length > 8}
        options={[
          ...field.options.map((o) => ({ value: o, label: o })),
          ...(current ? [{ value: CLEAR, label: "Clear" }] : []),
        ]}
        onChange={(v) => save(v === CLEAR ? null : v)}
      />
    );
  }

  if (field.type === "multi_select") {
    const picked = Array.isArray(value) ? value : [];
    const left = field.options.filter((o) => !picked.includes(o));
    return (
      <div className="col gap-2">
        {picked.length > 0 && (
          <div className="row gap-1" style={{ flexWrap: "wrap" }}>
            {picked.map((p) => (
              <Pill key={p} ring className="row gap-1 center">
                {p}
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Remove ${p}`}
                  disabled={busy}
                  onClick={() => save(picked.filter((x) => x !== p))}
                  style={{ border: 0, background: "none", padding: 0, cursor: "pointer", display: "inline-flex" }}
                >
                  <Ic.x style={{ width: 10, height: 10 }} />
                </button>
              </Pill>
            ))}
          </div>
        )}
        {left.length > 0 && (
          <Dropdown
            ariaLabel={`Add ${field.label}`}
            placeholder={picked.length ? "Add another" : "Not set"}
            value={null}
            disabled={busy}
            searchable={left.length > 8}
            options={left.map((o) => ({ value: o, label: o }))}
            onChange={(v) => save([...picked, v])}
          />
        )}
      </div>
    );
  }

  return <TypedControl field={field} value={value} busy={busy} onSave={save} />;
}

// Text, number and date: kept locally while typing, saved when it changes.
function TypedControl({ field, value, busy, onSave }: {
  field: FieldDef; value: CustomValue | undefined; busy: boolean; onSave: (v: unknown) => void;
}) {
  const stored = value === undefined ? "" : String(value);
  const [draft, setDraft] = useState(stored);
  useEffect(() => { setDraft(stored); }, [stored]);
  const commit = () => { if (draft.trim() !== stored) onSave(draft); };
  return (
    <input
      className="input"
      aria-label={field.label}
      type={field.type === "date" ? "date" : "text"}
      inputMode={field.type === "number" ? "decimal" : undefined}
      placeholder="Not set"
      value={draft}
      disabled={busy}
      onChange={(e) => {
        setDraft(e.target.value);
        // A date picker has no "typing" phase: save the pick right away.
        if (field.type === "date") onSave(e.target.value);
      }}
      onBlur={field.type === "date" ? undefined : commit}
      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } }}
    />
  );
}
