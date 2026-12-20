"use client";

import { useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Dropdown } from "@crumb/ui";

const VIEWS = [{ value: "board", label: "Board" }, { value: "timeline", label: "Timeline" }];

// Board (Now, Next, Later) or Timeline (by quarter), kept in ?view=.
export function ViewPick({ value }: { value: "board" | "timeline" }) {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const [, start] = useTransition();
  return (
    <Dropdown
      ariaLabel="Roadmap view"
      value={value}
      options={VIEWS}
      onChange={v => {
        const next = new URLSearchParams(params.toString());
        if (v === "timeline") next.set("view", "timeline"); else next.delete("view");
        start(() => router.replace(`${path}${next.size ? `?${next}` : ""}`, { scroll: false }));
      }}
    />
  );
}
