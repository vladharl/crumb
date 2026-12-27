"use client";

import { useTransition } from "@/lib/use-save";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Dropdown } from "@crumb/ui";

// Board (Now, Next, Later) or Timeline (by quarter), kept in ?view=. Words
// come from the page, in the visitor's language.
export function ViewPick({ value, label, views }: {
  value: "board" | "timeline";
  label: string;
  views: { board: string; timeline: string };
}) {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const [, start] = useTransition();
  return (
    <Dropdown
      ariaLabel={label}
      value={value}
      options={[{ value: "board", label: views.board }, { value: "timeline", label: views.timeline }]}
      onChange={v => {
        const next = new URLSearchParams(params.toString());
        if (v === "timeline") next.set("view", "timeline"); else next.delete("view");
        start(() => router.replace(`${path}${next.size ? `?${next}` : ""}`, { scroll: false }));
      }}
    />
  );
}
