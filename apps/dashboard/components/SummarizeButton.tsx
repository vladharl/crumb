"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Btn } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { summarize } from "@/app/(app)/summary-actions";

export function SummarizeButton({ kind, id, path, again }: { kind: string; id: string; path: string; again: boolean }) {
  const [busy, start] = useTransition();
  const router = useRouter();
  const toast = useToast();
  return (
    <Btn sm disabled={busy} onClick={() => start(async () => {
      const r = await summarize(kind, id, path).catch(() => ({ ok: false as const, error: "Couldn't summarize. Try again." }));
      if (!r.ok) { toast.show({ message: r.error, tone: "error" }); return; }
      router.refresh();
    })}>
      {busy ? "Summarizing…" : again ? "Refresh" : "Summarize"}
    </Btn>
  );
}
