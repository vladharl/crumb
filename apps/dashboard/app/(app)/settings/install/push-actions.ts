"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db, pushKeys } from "@crumb/db";
import { may } from "@/lib/permissions";
import { requireSession } from "@/lib/auth";
import { isDemo } from "@/lib/demo";
import { seal } from "@/lib/crypto-at-rest";
import { auditAs } from "@/lib/audit-server";
import { firebaseToken, readFirebaseKey } from "@/lib/push";
import { FeedbackSyncError } from "@/lib/signals/http";

type Result = { ok: true } | { ok: false; error: string };

async function admin() {
  const { workspace, user } = await requireSession();
  if (!may(user, "connections.manage")) return { ok: false as const, error: "forbidden" };
  if (isDemo(workspace)) return { ok: false as const, error: "demo_read_only" };
  return { ok: true as const, workspace, user };
}

// The Firebase service account key for push notifications. Google has to
// accept it before it is stored, sealed.
export async function savePushKey(json: string): Promise<Result> {
  const s = await admin();
  if (!s.ok) return s;
  const key = typeof json === "string" ? readFirebaseKey(json) : null;
  if (!key) return { ok: false, error: "bad_key" };
  try { await firebaseToken(key); } catch (err) {
    return { ok: false, error: err instanceof FeedbackSyncError && err.reason !== "transient" ? "rejected" : "unreachable" };
  }
  // Only the fields Crumb uses.
  const row = {
    projectId: key.projectId, brokenAt: null, createdAt: new Date(),
    key: seal(JSON.stringify({ type: "service_account", project_id: key.projectId, client_email: key.clientEmail, private_key: key.privateKey })),
  };
  await db.insert(pushKeys).values({ workspaceId: s.workspace.id, ...row }).onConflictDoUpdate({ target: pushKeys.workspaceId, set: row });
  await auditAs(s.workspace.id, s.user, { action: "push.connected", target: { type: "integration", label: `Firebase (${key.projectId})` } });
  revalidatePath("/settings/install");
  return { ok: true };
}

export async function removePushKey(): Promise<Result> {
  const s = await admin();
  if (!s.ok) return s;
  const gone = await db.delete(pushKeys).where(eq(pushKeys.workspaceId, s.workspace.id)).returning({ projectId: pushKeys.projectId });
  if (gone[0]) await auditAs(s.workspace.id, s.user, { action: "push.disconnected", target: { type: "integration", label: `Firebase (${gone[0].projectId})` } });
  revalidatePath("/settings/install");
  return { ok: true };
}
