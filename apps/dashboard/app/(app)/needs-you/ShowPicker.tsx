"use client";

import { useRouter } from "next/navigation";
import { Dropdown } from "@crumb/ui";
import { useNeedsYou } from "@/components/NeedsYou";

/** Needs you, or the activity feed that used to sit under the bell. One dropdown. */
export function ShowPicker({ show }: { show: "needs" | "activity" }) {
  const router = useRouter();
  const n = useNeedsYou().count();
  return (
    <Dropdown
      ariaLabel="Show"
      value={show}
      onChange={(v) => router.push(v === "activity" ? "/needs-you?show=activity" : "/needs-you")}
      buttonStyle={{ width: "auto", minWidth: 160 }}
      className="dd-inline"
      options={[
        { value: "needs", label: `Needs you · ${n}` },
        { value: "activity", label: "All activity" },
      ]}
    />
  );
}
