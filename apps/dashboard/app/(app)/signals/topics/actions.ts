"use server";

import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { db, signals, signalTopics } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { createTopic, editTopic, type TopicEdit } from "@/lib/signals/taxonomy";
import { learnPlacement, placeLoose } from "@/lib/signals/process";
import { embedText } from "@/lib/ai/embeddings";
import { hasFeature } from "@/lib/entitlements";

export type Result = { ok: true; id?: string } | { ok: false; error: string };
const UUID = /^[0-9a-f-]{36}$/i;

// Admins and PMs shape the topic tree; everyone can read it.
async function editor() {
  const { workspace, user } = await getActiveSession();
  if ((user.role !== "admin" && user.role !== "pm") || isDemo(workspace)) throw new Error("forbidden");
  return { workspace, user };
}

const done = (id?: string) => {
  revalidatePath("/signals/topics");
  revalidatePath("/signals/topics/history");
  if (id) revalidatePath(`/signals/topics/${id}`);
  revalidatePath("/signals");
};

export async function changeTopic(id: string, edit: TopicEdit): Promise<Result> {
  let s; try { s = await editor(); } catch { return { ok: false, error: "Only admins and PMs can change topics." }; }
  if (!UUID.test(id)) return { ok: false, error: "That topic no longer exists." };
  if (edit.kind === "move" && edit.parentId && !UUID.test(edit.parentId)) return { ok: false, error: "Pick a topic." };
  if (edit.kind === "merge" && !UUID.test(edit.intoId)) return { ok: false, error: "Pick a topic." };
  const r = await editTopic(s.workspace.id, id, edit, s.user.id);
  if (!r.ok) return r;
  done(edit.kind === "merge" ? edit.intoId : id);
  return { ok: true, id: edit.kind === "merge" ? edit.intoId : id };
}

export async function addTopic(input: { name: string; description: string; parentId: string | null }): Promise<Result> {
  let s; try { s = await editor(); } catch { return { ok: false, error: "Only admins and PMs can add topics." }; }
  if (input.parentId && !UUID.test(input.parentId)) return { ok: false, error: "Pick a topic." };
  // Its starting point: the name and description, embedded like a signal (Cloud AI).
  const text = [input.name, input.description].filter(Boolean).join(". ");
  const centroid = hasFeature(s.workspace, "ai") ? await embedText(text) : null;
  const r = await createTopic(s.workspace.id, { name: input.name, description: input.description || null, parentId: input.parentId, centroid }, s.user.id);
  if (!r.ok) return r;
  if (centroid) await placeLoose(s.workspace.id);
  done(r.id);
  return { ok: true, id: r.id };
}

// A teammate puts one signal in a topic (or takes it out). The topic learns
// from it; PR 3's accuracy report counts it as a correction.
export async function placeSignal(signalId: string, topicId: string | null): Promise<Result> {
  let s; try { s = await editor(); } catch { return { ok: false, error: "Only admins and PMs can move signals." }; }
  if (!UUID.test(signalId) || (topicId && !UUID.test(topicId))) return { ok: false, error: "Pick a topic." };
  if (topicId) {
    const [t] = await db.select({ id: signalTopics.id }).from(signalTopics).where(and(eq(signalTopics.id, topicId), eq(signalTopics.workspaceId, s.workspace.id))).limit(1);
    if (!t) return { ok: false, error: "That topic no longer exists." };
  }
  const [row] = await db.update(signals).set({ topicId, topicSource: "human", topicScore: null })
    .where(and(eq(signals.id, signalId), eq(signals.workspaceId, s.workspace.id))).returning({ embedding: signals.embedding });
  if (!row) return { ok: false, error: "That signal no longer exists." };
  if (topicId) await learnPlacement(topicId, row.embedding);
  done(topicId ?? undefined);
  return { ok: true };
}
