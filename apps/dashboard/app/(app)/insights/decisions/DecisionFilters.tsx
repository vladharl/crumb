"use client";

import { useRouter } from "next/navigation";
import { Dropdown } from "@crumb/ui";

const STATUS = [
  { value: "", label: "All decisions" },
  { value: "planned", label: "Planned" },
  { value: "deferred", label: "Set aside" },
  { value: "declined", label: "Won’t ship" },
];

export function DecisionFilters({ status, owner, owners }: {
  status: string | null; owner: string | null; owners: Array<{ value: string; label: string }>;
}) {
  const router = useRouter();
  const go = (next: { status?: string | null; owner?: string | null }) => {
    const q = new URLSearchParams();
    const st = next.status !== undefined ? next.status : status;
    const ow = next.owner !== undefined ? next.owner : owner;
    if (st) q.set("status", st);
    if (ow) q.set("owner", ow);
    router.push(`/insights/decisions${q.size ? `?${q}` : ""}`);
  };
  return (
    <>
      <Dropdown size="sm" ariaLabel="Decision" value={status ?? ""} options={STATUS} onChange={v => go({ status: v || null })} />
      <Dropdown size="sm" ariaLabel="Owner" value={owner ?? ""} searchable={owners.length > 8}
        options={[{ value: "", label: "Any owner" }, ...owners]} onChange={v => go({ owner: v || null })} />
    </>
  );
}
