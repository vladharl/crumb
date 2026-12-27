"use client";

import { useState } from "react";
import { attempt, useTransition } from "@/lib/use-save";
import { Dropdown } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { placeSignal } from "./topics/actions";

const NONE = "none";

/** Put one signal in a topic. The topic learns from it, and the accuracy report counts it. */
export function TopicPicker({ signalId, current, topics }: {
  signalId: string;
  current: string | null;
  topics: Array<{ id: string; name: string }>;
}) {
  const toast = useToast();
  const [value, setValue] = useState(current ?? NONE);
  const [pending, start] = useTransition();
  const pick = (v: string) => {
    if (v === value) return;
    const before = value;
    setValue(v);
    start(async () => {
      const r = await attempt(placeSignal(signalId, v === NONE ? null : v));
      if (!r.ok) { setValue(before); toast.show({ message: r.error, tone: "error" }); }
    });
  };
  return (
    <Dropdown size="sm" ariaLabel="Topic" value={value} disabled={pending} searchable={topics.length > 8}
      options={[{ value: NONE, label: "No topic" }, ...topics.map(t => ({ value: t.id, label: t.name }))]}
      onChange={pick} buttonStyle={{ width: "auto", maxWidth: 240 }} />
  );
}
