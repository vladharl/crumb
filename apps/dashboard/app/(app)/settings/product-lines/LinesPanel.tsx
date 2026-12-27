"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Btn, Card, CardHead, Dropdown } from "@crumb/ui";
import { MultiPick } from "@/components/MultiPick";
import { Info } from "../../insights/charts";
import { useToast } from "@/components/toast";
import { useConfirm } from "@/components/confirm";
import { deleteLine, saveLine, type Result } from "./actions";

type Opt = { value: string; label: string };
type Line = { id: string; name: string; ownerId: string | null; themeIds: string[] };

const NOBODY = "__none";

export function LinesPanel({ canEdit, lines, themes, members }: { canEdit: boolean; lines: Line[]; themes: Opt[]; members: Opt[] }) {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, start] = useTransition();
  const [edit, setEdit] = useState<Line | "new" | null>(null);
  const themeName = (id: string) => themes.find(t => t.value === id)?.label ?? "a removed area";
  const ownerName = (id: string | null) => members.find(m => m.value === id)?.label ?? null;
  const taken = new Map(lines.flatMap(l => l.themeIds.map(t => [t, l.id] as const)));
  const unassigned = themes.filter(t => !taken.has(t.value));

  function run(fn: () => Promise<Result>, ok: string, after?: () => void) {
    start(async () => {
      const r = await fn();
      if (!r.ok) { toast.show({ message: r.error, tone: "error" }); return; }
      toast.show({ message: ok });
      after?.();
      router.refresh();
    });
  }

  return (
    <div className="col gap-4">
      <Card>
        <CardHead title={<>Products <Info>A product is something you sell. An area is a part of it, like Mail or Calendar. Group your areas by product to compare products in Reports.</Info></>} after={(
          <div className="row gap-2">
            {lines.length > 0 && <Link href="/insights/portfolio" className="btn sm" style={{ textDecoration: "none" }}>Compare products</Link>}
            {canEdit && <Btn sm onClick={() => setEdit("new")} disabled={busy}>Add product</Btn>}
          </div>
        )} />
        <div className="card-body col">
          {edit === "new" && <LineForm themes={themes} taken={taken} members={members} busy={busy} onCancel={() => setEdit(null)}
            onSave={v => run(() => saveLine(v), "Product added", () => setEdit(null))} />}
          {lines.length === 0 && edit !== "new" && <p className="text-sm muted" style={{ margin: 0 }}>No products yet. You need them only if you sell more than one.</p>}
          {lines.map(l => edit !== "new" && edit?.id === l.id ? (
            <LineForm key={l.id} initial={l} themes={themes} taken={taken} members={members} busy={busy} onCancel={() => setEdit(null)}
              onSave={v => run(() => saveLine({ ...v, id: l.id }), "Product saved", () => setEdit(null))} />
          ) : (
            <div key={l.id} className="row gap-2 wf-row" style={{ alignItems: "center" }}>
              <div className="col grow" style={{ minWidth: 0 }}>
                <span className="fw-med">{l.name}</span>
                <span className="text-xs muted truncate">
                  {l.themeIds.length ? l.themeIds.map(themeName).join(", ") : "No areas yet"}{ownerName(l.ownerId) ? ` · ${ownerName(l.ownerId)}` : ""}
                </span>
              </div>
              {canEdit && (
                <>
                  <Btn sm variant="ghost" onClick={() => setEdit(l)} disabled={busy}>Edit</Btn>
                  <Btn sm variant="ghost" disabled={busy} onClick={async () => {
                    if (await confirm({ title: `Delete ${l.name}?`, body: "Its areas and requests stay. They just have no product.", confirmLabel: "Delete", destructive: true })) {
                      run(() => deleteLine(l.id), "Product deleted");
                    }
                  }}>Delete</Btn>
                </>
              )}
            </div>
          ))}
          {lines.length > 0 && unassigned.length > 0 && (
            <p className="text-xs muted" style={{ margin: "10px 0 0" }}>No product: {unassigned.map(t => t.label).join(", ")}</p>
          )}
        </div>
      </Card>
    </div>
  );
}

function LineForm({ initial, themes, taken, members, busy, onSave, onCancel }: {
  initial?: Line; themes: Opt[]; taken: Map<string, string>; members: Opt[]; busy: boolean;
  onSave: (v: { name: string; ownerId: string | null; themeIds: string[] }) => void; onCancel: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [owner, setOwner] = useState(initial?.ownerId ?? NOBODY);
  const [themeIds, setThemeIds] = useState<string[]>(initial?.themeIds ?? []);
  // A theme in another line shows which one it would leave.
  const opts = themes.map(t => {
    const other = taken.get(t.value);
    return other && other !== initial?.id ? { value: t.value, label: `${t.label} (moves here)` } : t;
  });
  return (
    <div className="wf-form col gap-2">
      <div className="wf-grid">
        <label className="text-xs muted" htmlFor="pl-name">Name</label>
        <input id="pl-name" className="input" value={name} maxLength={60} onChange={e => setName(e.target.value)} placeholder="Mobile POS" />
        <label className="text-xs muted">Areas</label>
        <MultiPick ariaLabel="Areas" none={themes.length ? "Pick areas" : "No areas yet"} options={opts} value={themeIds} onChange={setThemeIds} disabled={!themes.length} />
        <label className="text-xs muted">Owner</label>
        <Dropdown ariaLabel="Owner" value={owner} options={[{ value: NOBODY, label: "Nobody" }, ...members]} onChange={setOwner} />
      </div>
      <div className="row gap-2" style={{ justifyContent: "flex-end" }}>
        <Btn sm onClick={onCancel} disabled={busy}>Cancel</Btn>
        <Btn sm variant="primary" disabled={busy || !name.trim()} onClick={() => onSave({ name, ownerId: owner === NOBODY ? null : owner, themeIds })}>Save</Btn>
      </div>
    </div>
  );
}
