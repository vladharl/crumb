"use server";

import { may } from "@/lib/permissions";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db, workspaces, type ScoringConfig } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { listFields } from "@/lib/custom-fields-db";
import { compileFormula, NAME_MAX } from "@/lib/scoring";
import { scoreFields } from "@/lib/scoring-config";

export type Result = { ok: true } | { ok: false; error: string };

export async function saveScoring(input: ScoringConfig): Promise<Result> {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "settings.manage") || isDemo(workspace)) return { ok: false, error: "Your role can't change scoring." };
  let next: ScoringConfig | null;
  if (input.preset === "revenue") next = null;
  else if (input.preset === "rice") next = { preset: "rice" };
  else if (input.preset === "custom") {
    const name = String(input.name ?? "").replace(/\s+/g, " ").trim().slice(0, NAME_MAX);
    if (!name) return { ok: false, error: "Give the score a name." };
    const formula = String(input.formula ?? "").trim();
    const [itemDefs, accountDefs] = await Promise.all([listFields(workspace.id, "item"), listFields(workspace.id, "account")]);
    const compiled = compileFormula(formula, scoreFields(itemDefs, accountDefs).map(f => f.label));
    if (!compiled.ok) return { ok: false, error: compiled.error };
    next = { preset: "custom", name, formula };
  } else return { ok: false, error: "Pick a score." };
  await db.update(workspaces).set({ scoring: next }).where(eq(workspaces.id, workspace.id));
  revalidatePath("/settings/scoring");
  revalidatePath("/inbox");
  return { ok: true };
}
