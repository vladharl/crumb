"use client";

import { useRouter } from "next/navigation";
import { Dropdown } from "@crumb/ui";
import { RANGES } from "@/lib/areas-range";

/** The portfolio's date range, kept in the URL as `t`. */
export function RangePick({ value }: { value: string }) {
  const router = useRouter();
  return (
    <Dropdown ariaLabel="Date range" value={value} options={RANGES.map(r => ({ value: r.key, label: r.label }))}
      onChange={v => router.push(v === "3m" ? "/insights/portfolio" : `/insights/portfolio?t=${v}`, { scroll: false })} />
  );
}
