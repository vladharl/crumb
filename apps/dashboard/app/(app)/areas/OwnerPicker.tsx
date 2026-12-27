"use client";

import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Dropdown } from "@crumb/ui";
import { setAreaOwner } from "./actions";

const NONE = "__none";

/** The owner of a theme or area, as a dropdown for admins and PMs. */
export function OwnerPicker({ areaId, ownerId, members }: { areaId: string; ownerId: string | null; members: Array<{ id: string; name: string }> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Dropdown
      size="sm"
      ariaLabel="Owner"
      value={ownerId ?? NONE}
      searchable={members.length > 8}
      options={[{ value: NONE, label: "No owner" }, ...members.map(m => ({ value: m.id, label: m.name }))]}
      onChange={(v) => start(async () => { await setAreaOwner(areaId, v === NONE ? null : v); router.refresh(); })}
      buttonStyle={{ width: "auto", opacity: pending ? 0.6 : 1 }}
    />
  );
}
