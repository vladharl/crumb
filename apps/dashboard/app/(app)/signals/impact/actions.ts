"use server";

import { may } from "@/lib/permissions";
import { revalidatePath } from "next/cache";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { importOutcomes, parseOutcomes } from "@/lib/signals/impact";

type Result = { ok: true; added: number; skipped: number; unmatched: number } | { ok: false; error: string };

/** Admins and PMs upload churn and conversion events (CSV or JSON). */
export async function uploadOutcomes(form: FormData): Promise<Result> {
  const { workspace, user } = await getActiveSession();
  if ((!may(user, "requests.edit")) || isDemo(workspace)) return { ok: false, error: "Your role can't upload outcomes." };
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Choose a file." };
  if (file.size > 10 * 1024 * 1024) return { ok: false, error: "That file is over 10 MB." };
  const p = parseOutcomes(await file.text());
  if (p.error) return { ok: false, error: p.error };
  const r = await importOutcomes(workspace.id, p.rows);
  revalidatePath("/signals/impact");
  return { ok: true, added: r.added, skipped: p.skipped, unmatched: r.unmatched };
}
