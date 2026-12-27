"use client";

import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Switch } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { setDecisionLog } from "../../automation/actions";

/** Planned, Set aside and Won't ship ask for a reason and an owner. */
export function ReasonSwitch({ on, canEdit }: { on: boolean; canEdit: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, start] = useTransition();
  return (
    <div className="row gap-3 center">
      <span className="text-sm grow">Ask for a reason and an owner on Planned, Set aside and Won’t ship</span>
      <Switch on={on} label="Ask for a reason" disabled={!canEdit || busy} onClick={() => start(async () => {
        const r = await setDecisionLog(!on);
        toast.show(r.ok ? { message: on ? "Reasons are optional" : "Crumb asks for a reason" } : { message: r.error, tone: "error" });
        if (r.ok) router.refresh();
      })} />
    </div>
  );
}
