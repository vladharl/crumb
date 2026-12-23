"use client";

import { usePathname, useRouter } from "next/navigation";
import { Dropdown } from "@crumb/ui";

export type IntegrationShow = "all" | "on" | "fix" | "off";

/** One dropdown for which integrations the page lists, by state. */
export function StatusPicker({ show, counts }: { show: IntegrationShow; counts: Record<IntegrationShow, number> }) {
  const router = useRouter();
  const pathname = usePathname();
  const label = (v: IntegrationShow, text: string) => `${text} · ${counts[v]}`;
  return (
    <Dropdown
      ariaLabel="Show"
      value={show}
      onChange={(v) => router.replace(v === "all" ? pathname : `${pathname}?show=${v}`, { scroll: false })}
      buttonStyle={{ width: "auto", minWidth: 170 }}
      className="dd-inline"
      options={[
        { value: "all", label: label("all", "All") },
        { value: "on", label: label("on", "On") },
        { value: "fix", label: label("fix", "To reconnect") },
        { value: "off", label: label("off", "Not added") },
      ]}
    />
  );
}
