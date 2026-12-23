"use client";

import { useRouter } from "next/navigation";
import { Dropdown } from "@crumb/ui";

const OPTIONS = [
  { value: "all", label: "Everything" },
  { value: "sent", label: "Sent somewhere" },
  { value: "fix", label: "Fixes" },
  { value: "yes", label: "After your yes" },
  { value: "alert", label: "Alerts" },
];

export function LogFilter({ value }: { value: string }) {
  const router = useRouter();
  return <Dropdown ariaLabel="Show" value={value} options={OPTIONS} onChange={v => router.push(v === "all" ? "/automation/log" : `/automation/log?show=${v}`)} />;
}
