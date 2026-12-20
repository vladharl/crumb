"use server";

import { revalidatePath } from "next/cache";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { refreshSummary, type SummaryKind } from "@/lib/summaries";

const KINDS: SummaryKind[] = ["account", "initiative", "area"];

export async function summarize(kind: string, id: string, path: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const { workspace, user } = await getActiveSession();
  if (!KINDS.includes(kind as SummaryKind)) return { ok: false, error: "Not found." };
  if (isDemo(workspace) || user.role === "viewer") return { ok: false, error: "Viewers can read summaries but not make them." };
  const r = await refreshSummary(workspace, user.id, kind as SummaryKind, id);
  if (!r.ok) return r;
  if (typeof path === "string" && path.startsWith("/")) revalidatePath(path);
  return { ok: true };
}
