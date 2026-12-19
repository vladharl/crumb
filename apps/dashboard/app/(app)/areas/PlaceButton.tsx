"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/toast";
import { placeRequestsWithAi } from "./actions";

export function PlaceButton() {
  const router = useRouter();
  const toast = useToast();
  const [busy, start] = useTransition();
  return (
    <button type="button" className="btn sm" disabled={busy} onClick={() => start(async () => {
      const r = await placeRequestsWithAi();
      if (!r.ok) { toast.show({ message: "Couldn't place requests right now.", tone: "error" }); return; }
      toast.show({ message: r.placed ? `Placed ${r.placed} request${r.placed === 1 ? "" : "s"}.` : "No good matches. Place the rest by hand." });
      router.refresh();
    })}>{busy ? "Placing…" : "Place with AI"}</button>
  );
}
