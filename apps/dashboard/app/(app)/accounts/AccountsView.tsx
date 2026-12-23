"use client";

import { useRouter } from "next/navigation";
import { Dropdown } from "@crumb/ui";

export const ACCOUNT_VIEWS = [
  { value: "flat", label: "Biggest first" },
  { value: "renews", label: "Renews soonest" },
  { value: "risk", label: "Most at risk" },
  { value: "tree", label: "By parent" },
] as const;
export type AccountsViewKey = (typeof ACCOUNT_VIEWS)[number]["value"];

/** The order of the list, or grouped under parents with rolled-up ARR. */
export function AccountsView({ view, only, arrHidden }: { view: AccountsViewKey; only: AccountsViewKey[]; arrHidden: boolean }) {
  const router = useRouter();
  return (
    <Dropdown
      ariaLabel="Order"
      value={view}
      // Without ARR the plain list goes by name (AccountsTableTile).
      options={ACCOUNT_VIEWS.filter(v => only.includes(v.value)).map(v => (arrHidden && v.value === "flat" ? { ...v, label: "By name" } : v))}
      onChange={v => router.push(v === "flat" ? "/accounts" : `/accounts?view=${v}`)}
    />
  );
}
