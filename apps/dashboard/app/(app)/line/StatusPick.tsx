"use client";

import { useRouter } from "next/navigation";
import { Dropdown } from "@crumb/ui";

const OPTIONS = [
  { value: "human", label: "Needs a person" },
  { value: "open", label: "With the assistant" },
  { value: "closed", label: "Closed" },
  { value: "all", label: "All conversations" },
];

export function StatusPick({ value }: { value: string }) {
  const router = useRouter();
  return <Dropdown ariaLabel="Show" value={value} options={OPTIONS} onChange={v => router.push(v === "human" ? "/line" : `/line?status=${v}`)} />;
}
