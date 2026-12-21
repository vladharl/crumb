"use client";

import { useRouter } from "next/navigation";
import { Dropdown } from "@crumb/ui";

const OUTCOMES = [{ value: "churn", label: "Churn" }, { value: "convert", label: "Conversion" }];
const WINDOWS = [{ value: "30", label: "Within 30 days" }, { value: "90", label: "Within 90 days" }, { value: "180", label: "Within 180 days" }];

/** Outcome and window, as dropdowns (the page reads both from the URL). */
export function ImpactPick({ outcome, days }: { outcome: string; days: number }) {
  const router = useRouter();
  const go = (o: string, d: string) => router.push(`/signals/impact?outcome=${o}&days=${d}`, { scroll: false });
  return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
      <Dropdown size="sm" ariaLabel="Outcome" value={outcome} options={OUTCOMES} onChange={v => go(v, String(days))} buttonStyle={{ width: "auto" }} />
      <Dropdown size="sm" ariaLabel="Window" value={String(days)} options={WINDOWS} onChange={v => go(outcome, v)} buttonStyle={{ width: "auto" }} />
    </div>
  );
}
