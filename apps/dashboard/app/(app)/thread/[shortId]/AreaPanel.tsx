"use client";

import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Card, CardHead, Dropdown } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { setItemArea } from "../../areas/actions";

export type AreaPanelData = { current: string | null; byAi: boolean; options: Array<{ id: string; label: string }> };

const NONE = "__none";

// Where this request sits on the product map. One pick, saved at once.
export function AreaPanel({ itemShortId, data, canManage }: { itemShortId: string; data: AreaPanelData; canManage: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, start] = useTransition();
  if (!data.options.length) return null;
  const label = data.options.find((o) => o.id === data.current)?.label ?? null;

  const pick = (v: string) => start(async () => {
    const r = await setItemArea(itemShortId, v === NONE ? null : v);
    if (!r.ok) { toast.show({ message: "Couldn't move it.", tone: "error" }); return; }
    router.refresh();
  });

  return (
    <Card>
      <CardHead title="Product area" after={data.current && data.byAi ? <span className="text-xs muted">Placed by AI</span> : null} />
      <div className="card-body col gap-2">
        {canManage ? (
          <Dropdown
            ariaLabel="Product area"
            placeholder="Not on the map"
            value={data.current}
            disabled={busy}
            searchable
            options={[...data.options.map((o) => ({ value: o.id, label: o.label })), ...(data.current ? [{ value: NONE, label: "Take off the map" }] : [])]}
            onChange={pick}
          />
        ) : (
          <span className="text-sm">{label ?? <span className="muted">Not on the map</span>}</span>
        )}
        {data.current && <Link href={`/areas?area=${data.current}`} className="text-xs">See on the map</Link>}
      </div>
    </Card>
  );
}
