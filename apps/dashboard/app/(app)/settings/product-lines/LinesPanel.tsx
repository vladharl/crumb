"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Btn, Card, CardHead, Dropdown } from "@crumb/ui";
import { MultiPick } from "@/components/MultiPick";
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
  const themeName = (id: string) => themes.find(t => t.value === id)?.label ?? "a removed theme";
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
        <CardHead title="Product lines" after={(
          <div className="row gap-2">
            {lines.length > 0 && <Link href="/insights/portfolio" className="btn sm" style={{ textDecoration: "none" }}>Open portfolio</Link>}
            {canEdit && <Btn sm onClick={() => setEdit("new")} disabled={busy}>Add product line</Btn>}
          </div>
        )} />
        <div className="card-body col">
          <p className="text-sm muted" style={{ margin: "0 0 10px" }}>
            A product line is a product you sell. A theme is one part of a product, and you edit themes in <Link href="/areas" style={{ color: "inherit" }}>Areas</Link>. A line can hold several themes, but a theme is in one line only. If you sell one product, you don&apos;t need lines.
          </p>
          {edit === "new" && <LineForm themes={themes} taken={taken} members={members} busy={busy} onCancel={() => setEdit(null)}
            onSave={v => run(() => saveLine(v), "Product line added", () => setEdit(null))} />}
          {lines.length === 0 && edit !== "new" && <p className="text-sm muted" style={{ margin: 0 }}>No product lines yet. Add two or more to compare them in the portfolio.</p>}
          {lines.map(l => edit !== "new" && edit?.id === l.id ? (
            <LineForm key={l.id} initial={l} themes={themes} taken={taken} members={members} busy={busy} onCancel={() => setEdit(null)}
              onSave={v => run(() => saveLine({ ...v, id: l.id }), "Product line saved", () => setEdit(null))} />
          ) : (
            <div key={l.id} className="row gap-2 wf-row" style={{ alignItems: "center" }}>
              <div className="col grow" style={{ minWidth: 0 }}>
                <span className="fw-med">{l.name}</span>
                <span className="text-xs muted truncate">
                  {l.themeIds.length ? l.themeIds.map(themeName).join(", ") : "No themes yet"}{ownerName(l.ownerId) ? ` · ${ownerName(l.ownerId)}` : ""}
                </span>
              </div>
              {canEdit && (
                <>
                  <Btn sm variant="ghost" onClick={() => setEdit(l)} disabled={busy}>Edit</Btn>
                  <Btn sm variant="ghost" disabled={busy} onClick={async () => {
                    if (await confirm({ title: `Delete ${l.name}?`, body: "Its themes and requests stay. They just have no product line.", confirmLabel: "Delete", destructive: true })) {
                      run(() => deleteLine(l.id), "Product line deleted");
                    }
                  }}>Delete</Btn>
                </>
              )}
            </div>
          ))}
          {lines.length > 0 && unassigned.length > 0 && (
            <p className="text-xs muted" style={{ margin: "10px 0 0" }}>Not in a line: {unassigned.map(t => t.label).join(", ")}</p>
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
        <label className="text-xs muted">Themes</label>
        <MultiPick ariaLabel="Themes" none={themes.length ? "Pick themes" : "No product map yet"} options={opts} value={themeIds} onChange={setThemeIds} disabled={!themes.length} />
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
