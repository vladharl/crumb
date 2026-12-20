"use client";

import { useRouter } from "next/navigation";
import { Dropdown } from "@crumb/ui";

/** Picks the release to compare with the one before it. */
export function ReleasePick({ query, value, versions }: { query: string; value: string; versions: string[] }) {
  const router = useRouter();
  return (
    <Dropdown size="sm" ariaLabel="Release" value={value} searchable={versions.length > 8}
      options={versions.map(v => ({ value: v, label: v }))}
      onChange={v => {
        const q = new URLSearchParams(query);
        q.set("version", v);
        router.push(`/signals/releases?${q.toString()}`, { scroll: false });
      }}
      buttonStyle={{ width: "auto" }} />
  );
}
