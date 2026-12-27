"use client";

import { useState } from "react";
import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Btn, Card, CardHead, Dropdown, Ic } from "@crumb/ui";
import { setItemInitiative, createInitiative } from "../../initiatives/actions";
import { InitiativeChip } from "../../initiatives/InitiativeChip";

export type ThreadInitiativeOption = {
  id: string;
  name: string;
  color: string | null;
};

export function InitiativePanel({
  itemShortId,
  current,
  options,
  canManage,
}: {
  itemShortId: string;
  current: ThreadInitiativeOption | null;
  options: ThreadInitiativeOption[];
  canManage: boolean;
}) {
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function pick(initiativeId: string | null) {
    startTransition(async () => {
      setError(null);
      const r = await setItemInitiative(itemShortId, initiativeId);
      if (r.ok) {
        setCreating(false);
        setNewName("");
        router.refresh();
      } else {
        setError(humanError(r.error));
      }
    });
  }

  function createAndPick() {
    const trimmed = newName.trim();
    if (!trimmed) { setError("Name is required."); return; }
    startTransition(async () => {
      setError(null);
      const r = await createInitiative({ name: trimmed });
      if (!r.ok) {
        setError(humanError(r.error));
        return;
      }
      const link = await setItemInitiative(itemShortId, r.id);
      if (link.ok) {
        setCreating(false);
        setNewName("");
        router.refresh();
      } else {
        setError(humanError(link.error));
      }
    });
  }

  if (!canManage) {
    return (
      <div className="prop">
        <span className="text-sm muted">Roadmap</span>
        {current ? <Link href={`/initiatives/${current.id}`} className="text-sm truncate">{current.name}</Link> : <span className="text-sm">Not on it</span>}
      </div>
    );
  }
  return (
    <>
      <div className="prop">
        <span className="text-sm muted">
          {current ? <Link href={`/initiatives/${current.id}`} title={`Open ${current.name}`} style={{ color: "inherit" }}>Roadmap</Link> : "Roadmap"}
        </span>
        <Dropdown
          size="sm"
          ariaLabel="Roadmap item"
          placeholder="Not on it"
          value={current?.id ?? NONE}
          disabled={pending}
          searchable={options.length > 8}
          onChange={v => {
            if (v === CREATE) { setCreating(true); return; }
            setCreating(false);
            pick(v === NONE ? null : v);
          }}
          options={[
            { value: NONE, label: "Not on it" },
            ...options.map(o => ({ value: o.id, label: o.name })),
            { value: CREATE, label: "+ Create new…" },
          ]}
        />
      </div>
      {creating && (
        <div className="col gap-2">
          <input
            className="input"
            aria-label="New roadmap item name"
            placeholder="e.g. User Management"
            value={newName}
            onChange={e => setNewName(e.target.value)}
            autoFocus
            maxLength={120}
            disabled={pending}
            style={{ padding: "6px 10px", height: 32 }}
          />
          <div className="row gap-2">
            <Btn sm variant="primary" onClick={createAndPick} disabled={pending || !newName.trim()}>
              {pending ? "Creating…" : "Create"}
            </Btn>
            <Btn sm onClick={() => { setCreating(false); setNewName(""); }} disabled={pending}>Cancel</Btn>
          </div>
        </div>
      )}
      {error && <span className="text-xs" style={{ color: "var(--err-text)" }}>{error}</span>}
    </>
  );
}

const NONE = "__none";
const CREATE = "__create";

function humanError(code: string): string {
  switch (code) {
    case "name_required": return "Name is required.";
    case "forbidden":     return "Your role can't change roadmap items.";
    default:              return "Something went wrong. Please try again.";
  }
}
