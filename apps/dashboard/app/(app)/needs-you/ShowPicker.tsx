"use client";

import { useRouter } from "next/navigation";
import { Dropdown } from "@crumb/ui";

/** What waits on you, or the activity feed that used to sit under the bell. One dropdown. */
export function ShowPicker({ show }: { show: "needs" | "activity" }) {
  const router = useRouter();
  return (
    <Dropdown
      ariaLabel="Show"
      value={show}
      onChange={(v) => router.push(v === "activity" ? "/needs-you?show=activity" : "/needs-you")}
      buttonStyle={{ width: "auto", minWidth: 160 }}
      className="dd-inline"
      options={[
        { value: "needs", label: "Waiting on you" },
        { value: "activity", label: "All activity" },
      ]}
    />
  );
}
