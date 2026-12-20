"use client";

import { useRouter } from "next/navigation";
import { Dropdown } from "@crumb/ui";
import type { FeedFilter } from "@/lib/notifications-feed";

/** All / Unread / Mentions as one dropdown. The choice lives in the URL. */
export function FeedFilterPicker({ filter, unread, mentions }: { filter: FeedFilter; unread: number; mentions: number }) {
  const router = useRouter();
  return (
    <Dropdown
      size="sm"
      ariaLabel="Show"
      value={filter}
      onChange={v => router.push(v === "all" ? "/needs-you?show=activity" : `/needs-you?show=activity&filter=${v}`)}
      buttonStyle={{ width: "auto", minWidth: 120 }}
      className="dd-inline"
      options={[
        { value: "all", label: "All" },
        { value: "unread", label: `Unread · ${unread}` },
        { value: "mentions", label: `Mentions · ${mentions}` },
      ]}
    />
  );
}
