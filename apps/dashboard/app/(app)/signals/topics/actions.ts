"use server";

import { may } from "@/lib/permissions";
import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { db, signals, signalEvals } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { createTopic, currentTaxonomyVersion, editTopic, type TopicEdit } from "@/lib/signals/taxonomy";
import { reviewSignal } from "@/lib/signals/accuracy";
import { parseGold } from "@/lib/signals/eval";
import { learnPlacement, placeLoose, signalsAiReady } from "@/lib/signals/process";
import { runAiScoped, scopeOf } from "@/lib/ai/scope";
import { embedText } from "@/lib/ai/embeddings";
import { consumeAiUnits } from "@/lib/usage";
import { hasFeature } from "@/lib/entitlements";

export type Result = { ok: true; id?: string } | { ok: false; error: string };
const UUID = /^[0-9a-f-]{36}$/i;

// Admins and PMs shape the topic tree; everyone can read it.
async function editor() {
  const { workspace, user } = await getActiveSession();
  if ((!may(user, "requests.edit")) || isDemo(workspace)) throw new Error("forbidden");
  return { workspace, user };
}

const done = (id?: string) => {
  revalidatePath("/signals/topics");
  revalidatePath("/signals/topics/history");
  if (id) revalidatePath(`/signals/topics/${id}`);
  revalidatePath("/signals");
};

export async function changeTopic(id: string, edit: TopicEdit): Promise<Result> {
  let s; try { s = await editor(); } catch { return { ok: false, error: "Your role can't change topics." }; }
  if (!UUID.test(id)) return { ok: false, error: "That topic no longer exists." };
  if (edit.kind === "move" && edit.parentId && !UUID.test(edit.parentId)) return { ok: false, error: "Pick a topic." };
  if (edit.kind === "merge" && !UUID.test(edit.intoId)) return { ok: false, error: "Pick a topic." };
  const r = await editTopic(s.workspace.id, id, edit, s.user.id);
  if (!r.ok) return r;
  done(edit.kind === "merge" ? edit.intoId : id);
  return { ok: true, id: edit.kind === "merge" ? edit.intoId : id };
}

export async function addTopic(input: { name: string; description: string; parentId: string | null }): Promise<Result> {
  let s; try { s = await editor(); } catch { return { ok: false, error: "Your role can't add topics." }; }
  if (input.parentId && !UUID.test(input.parentId)) return { ok: false, error: "Pick a topic." };
  // Its starting point: the name and description, embedded like a signal (Cloud AI).
  const text = [input.name, input.description].filter(Boolean).join(". ");
  const paid = hasFeature(s.workspace, "ai_agents") && await consumeAiUnits(s.workspace, "signals_ai", 1);
  const centroid = paid ? await runAiScoped(scopeOf(s.workspace), () => embedText(text)) : null;
  const r = await createTopic(s.workspace.id, { name: input.name, description: input.description || null, parentId: input.parentId, centroid }, s.user.id);
  if (!r.ok) return r;
  if (centroid) await placeLoose(s.workspace.id);
  done(r.id);
  return { ok: true, id: r.id };
}

// A teammate puts one signal in a topic (or takes it out). The topic learns
// from it, and the accuracy report counts it as a correction.
export async function placeSignal(signalId: string, topicId: string | null): Promise<Result> {
  let s; try { s = await editor(); } catch { return { ok: false, error: "Your role can't move feedback." }; }
  if (!UUID.test(signalId) || (topicId && !UUID.test(topicId))) return { ok: false, error: "Pick a topic." };
  const r = await reviewSignal(s.workspace.id, signalId, { via: "correction", topicId }, s.user.id);
  if (!r.ok) return r;
  if (topicId) await learnFrom(signalId, topicId);
  done(topicId ?? undefined);
  return { ok: true };
}

async function learnFrom(signalId: string, topicId: string) {
  const [row] = await db.select({ embedding: signals.embedding }).from(signals).where(eq(signals.id, signalId)).limit(1);
  if (row) await learnPlacement(topicId, row.embedding);
}

// A check from the review queue: the AI's topic and sentiment, kept or fixed.
export async function reviewSample(signalId: string, topicId: string | null, sentiment: -1 | 0 | 1 | null): Promise<Result> {
  let s; try { s = await editor(); } catch { return { ok: false, error: "Your role can't check topics." }; }
  if (!UUID.test(signalId) || (topicId && !UUID.test(topicId))) return { ok: false, error: "Pick a topic." };
  if (sentiment != null && ![-1, 0, 1].includes(sentiment)) return { ok: false, error: "Pick a sentiment." };
  const r = await reviewSignal(s.workspace.id, signalId, { via: "sample", topicId, sentiment }, s.user.id);
  if (!r.ok) return r;
  if (topicId) await learnFrom(signalId, topicId);
  revalidatePath("/signals/topics/accuracy");
  return { ok: true };
}

// A gold-set test: labeled rows, queued for the signals cron.
export async function uploadGoldSet(form: FormData): Promise<Result & { rows?: number; skipped?: number }> {
  let s; try { s = await editor(); } catch { return { ok: false, error: "Your role can't run tests." }; }
  if (!signalsAiReady(s.workspace)) return { ok: false, error: "Crumb AI is off for this workspace." };
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Choose a file." };
  if (file.size > 5 * 1024 * 1024) return { ok: false, error: "That file is over 5 MB." };
  const p = parseGold(await file.text());
  if (p.error) return { ok: false, error: p.error };
  const name = (String(form.get("name") ?? "").trim() || file.name).slice(0, 120);
  const [row] = await db.insert(signalEvals).values({
    workspaceId: s.workspace.id, name, rows: p.rows, byWorkspaceUserId: s.user.id,
    taxonomyVersion: await currentTaxonomyVersion(s.workspace.id),
  }).returning({ id: signalEvals.id });
  revalidatePath("/signals/topics/accuracy");
  return { ok: true, id: row!.id, rows: p.rows.length, skipped: p.skipped };
}
