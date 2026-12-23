"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { originFromHeaders } from "@/lib/origin";
import { startFix, type StartFix } from "@/lib/fix/run";
import { readLane } from "@/lib/flow/decide";
import { setLane } from "@/lib/flow/run";

export async function fixWithAi(itemShortId: string): Promise<StartFix> {
  const { workspace, user } = await getActiveSession();
  if (isDemo(workspace)) return { ok: false, error: "forbidden" };
  const r = await startFix(workspace, user, itemShortId, originFromHeaders(headers()));
  if (r.ok) revalidatePath(`/thread/${itemShortId}`);
  return r;
}

export async function moveLane(itemShortId: string, to: string): Promise<StartFix> {
  const { workspace, user } = await getActiveSession();
  const lane = readLane(to);
  if (isDemo(workspace) || !lane) return { ok: false, error: "forbidden" };
  const r = await setLane(workspace, user, itemShortId, lane);
  if (r.ok) { revalidatePath(`/thread/${itemShortId}`); revalidatePath("/inbox"); }
  return r;
}
