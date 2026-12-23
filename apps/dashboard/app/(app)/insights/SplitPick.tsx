"use client";

import { useRouter } from "next/navigation";
import { Dropdown } from "@crumb/ui";

/** How the "Requests over time" chart is split. Each choice is its own address. */
export function SplitPick({ value, options }: { value: string; options: Array<{ value: string; label: string; href: string }> }) {
  const router = useRouter();
  return (
    <Dropdown size="sm" ariaLabel="Split the chart" value={value} options={options} buttonStyle={{ width: "auto" }}
      onChange={v => { const o = options.find(x => x.value === v); if (o) router.push(o.href, { scroll: false }); }} />
  );
}
