"use client";

import { useRouter } from "next/navigation";
import { useDeleteItems } from "@/components/useDeleteItems";

/** Asks once more, then deletes with the app's usual Undo. */
export function DeletePicked({ rows, spam }: { rows: Array<{ shortId: string; title: string; mergedCount: number }>; spam: boolean }) {
  const router = useRouter();
  const remove = useDeleteItems({ onHidden: () => router.push("/inbox?tab=all") });
  return <button type="button" className="btn" onClick={() => remove(rows, spam ? "spam" : "delete")}>{spam ? "Mark as spam" : "Delete"}</button>;
}
