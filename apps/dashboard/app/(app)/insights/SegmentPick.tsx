"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Dropdown } from "@crumb/ui";

/** Picks how the loop-health table splits requests. Kept in the URL as `seg`. */
export function SegmentPick({ value, options }: { value: string; options: Array<{ value: string; label: string }> }) {
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  return (
    <Dropdown
      ariaLabel="Split by"
      value={value}
      options={options}
      onChange={v => {
        const p = new URLSearchParams(sp.toString());
        p.set("seg", v);
        router.push(`${path}?${p.toString()}`, { scroll: false });
      }}
    />
  );
}
