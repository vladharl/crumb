"use server";

import { connectFailed } from "@/lib/integrations/connect-log";
import { may } from "@/lib/permissions";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db, accounts, workspaces, type SuccessConfig } from "@crumb/db";
import { sql } from "drizzle-orm";
import { getActiveSession } from "@/lib/server";
import { integrationsAllowed } from "@/lib/entitlements";
import { seal } from "@/lib/crypto-at-rest";
import { auditAs } from "@/lib/audit-server";
import { isDemo } from "@/lib/demo";
import { GainsightAuthError, cleanGainsightUrl, listCompanies, validField, type GsConfig } from "@/lib/integrations/gainsight";
import { syncGainsight } from "@/lib/success-sync";
import { log } from "@/lib/log";

// Settings > Connections > Gainsight. Admin only. Connect checks the key with
// one Company query before it is stored (sealed), then syncs once.
export type SuccessResult = { ok: true; matched?: number } | { ok: false; error: string };

async function adminSession(needsPlan = true) {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "connections.manage")) return { ok: false as const, error: "forbidden" };
  if (isDemo(workspace)) return { ok: false as const, error: "demo_read_only" };
  if (needsPlan && !integrationsAllowed(workspace)) return { ok: false as const, error: "plan_required" };
  return { ok: true as const, workspace, user };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type GainsightInput = {
  baseUrl: string; key: string;
  healthField: string; renewalField: string; riskField: string;
  activityType: string; author: string;
};

export async function connectGainsight(input: GainsightInput): Promise<SuccessResult> {
  const s = await adminSession();
  if (!s.ok) return s;
  const baseUrl = cleanGainsightUrl(input.baseUrl);
  const key = (input.key ?? "").trim();
  if (!baseUrl) return { ok: false, error: "gs_bad_url" };
  if (key.length < 16 || /\s/.test(key)) return { ok: false, error: "gs_bad_key" };
  const fields = [input.healthField, input.renewalField, input.riskField].map(f => (f ?? "").trim());
  if (!fields.every(validField)) return { ok: false, error: "gs_bad_field" };
  const activityType = (input.activityType ?? "").trim().slice(0, 80);
  const author = (input.author ?? "").trim().toLowerCase();
  if (activityType && !EMAIL.test(author)) return { ok: false, error: "gs_bad_author" };
  const cfg: GsConfig = {
    baseUrl, key: seal(key),
    healthField: fields[0]!, renewalField: fields[1]!, riskField: fields[2]!,
    activityType, author: activityType ? author : "",
    brokenAt: null, syncedAt: null,
  };
  try {
    await listCompanies(cfg, 1);
  } catch (err) {
    connectFailed("gainsight", err instanceof GainsightAuthError ? "auth" : "unreachable", { workspaceId: s.workspace.id, err });
    if (err instanceof GainsightAuthError) return { ok: false, error: "gs_rejected" };
    log.warn("gainsight connect failed", { scope: "crumb/gainsight", workspaceId: s.workspace.id, err: String(err) });
    return { ok: false, error: "gs_unreachable" };
  }
  const success: SuccessConfig = { ...(s.workspace.success ?? {}), gainsight: cfg };
  await db.update(workspaces).set({ success }).where(eq(workspaces.id, s.workspace.id));
  await auditAs(s.workspace.id, s.user, { action: "success.connected", target: { type: "integration", label: `Gainsight (${new URL(baseUrl).hostname})` } });
  const r = await syncGainsight({ ...s.workspace, success });
  revalidatePath("/settings", "layout");
  return { ok: true, matched: r.ok ? r.matched : undefined };
}

export async function syncGainsightNow(): Promise<SuccessResult> {
  const s = await adminSession();
  if (!s.ok) return s;
  const r = await syncGainsight(s.workspace);
  revalidatePath("/settings", "layout");
  return r.ok ? { ok: true, matched: r.matched } : { ok: false, error: r.error === "auth" ? "gs_rejected" : "gs_unreachable" };
}

export async function disconnectGainsight(): Promise<SuccessResult> {
  const s = await adminSession(false);
  if (!s.ok) return s;
  await db.update(workspaces).set({ success: sql`coalesce(${workspaces.success}, '{}'::jsonb) - 'gainsight'` }).where(eq(workspaces.id, s.workspace.id));
  await db.update(accounts).set({ success: sql`${accounts.success} - 'gainsight'` }).where(eq(accounts.workspaceId, s.workspace.id));
  await auditAs(s.workspace.id, s.user, { action: "success.disconnected", target: { type: "integration", label: "Gainsight" } });
  revalidatePath("/settings", "layout");
  return { ok: true };
}
