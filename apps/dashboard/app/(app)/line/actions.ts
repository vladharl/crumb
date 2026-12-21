"use server";

import { revalidatePath } from "next/cache";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { setConversationStatus, teammateSays } from "@/lib/line/engine";

export type Result = { ok: true } | { ok: false; error: string };

export async function replyInConversation(id: string, text: string): Promise<Result> {
  const { workspace, user } = await getActiveSession();
  if (user.role === "viewer" || isDemo(workspace)) return { ok: false, error: "Viewers can't reply to customers." };
  const m = await teammateSays(workspace.id, id, user, text);
  if (!m) return { ok: false, error: "Write a message first." };
  revalidatePath(`/line/${id}`);
  return { ok: true };
}

export async function changeConversation(id: string, status: "open" | "human" | "closed"): Promise<Result> {
  const { workspace, user } = await getActiveSession();
  if (user.role === "viewer" || isDemo(workspace)) return { ok: false, error: "Viewers can't change conversations." };
  const ok = await setConversationStatus(workspace.id, id, status, user);
  if (!ok) return { ok: false, error: "That conversation is gone." };
  revalidatePath(`/line/${id}`);
  revalidatePath("/line");
  return { ok: true };
}
