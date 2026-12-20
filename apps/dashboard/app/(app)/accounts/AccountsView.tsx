"use client";

import { useRouter } from "next/navigation";
import { Dropdown } from "@crumb/ui";

/** Flat list or grouped under parents, with rolled-up ARR. */
export function AccountsView({ view }: { view: "flat" | "tree" }) {
  const router = useRouter();
  return (
    <Dropdown
      ariaLabel="View"
      value={view}
      options={[{ value: "flat", label: "All accounts" }, { value: "tree", label: "By parent" }]}
      onChange={v => router.push(v === "tree" ? "/accounts?view=tree" : "/accounts")}
    />
  );
}
