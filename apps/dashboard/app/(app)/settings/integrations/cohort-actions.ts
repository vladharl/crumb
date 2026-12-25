"use server";

import { connectFailed } from "@/lib/integrations/connect-log";
import { may } from "@/lib/permissions";
import { and, count, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db, analyticsConnections, cohorts } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { integrationsAllowed } from "@/lib/entitlements";
import { seal } from "@/lib/crypto-at-rest";
import { auditAs } from "@/lib/audit-server";
import { isDemo } from "@/lib/demo";
import { FeedbackSyncError } from "@/lib/integrations/feedback/types";
import { listPostHogCohorts } from "@/lib/integrations/analytics/posthog";
import { listAmplitudeCohorts } from "@/lib/integrations/analytics/amplitude";
import { syncConnection } from "@/lib/integrations/analytics/sync";
import { ANALYTICS_NAMES, MAX_SELECTED, type AnalyticsProvider, type Region } from "@/lib/integrations/analytics/types";
import { log } from "@/lib/log";

// Settings > Connections > Product analytics. Admin only: the key reads
// every person in the tool. Errors are codes CohortCard.tsx words.
export type CohortResult = { ok: true } | { ok: false; error: string };

async function admin(needsPlan = true) {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "connections.manage")) return { ok: false as const, error: "forbidden" };
  if (isDemo(workspace)) return { ok: false as const, error: "demo_read_only" };
  if (needsPlan && !integrationsAllowed(workspace)) return { ok: false as const, error: "plan_required" };
  return { ok: true as const, workspace, user };
}

const region = (v: unknown): Region => (v === "eu" ? "eu" : "us");

export async function connectAnalytics(input: {
  provider: AnalyticsProvider; region: string; projectId?: string; key?: string; secretKey?: string;
}): Promise<CohortResult> {
  const s = await admin();
  if (!s.ok) return s;
  const provider = input.provider === "amplitude" ? "amplitude" : input.provider === "posthog" ? "posthog" : null;
  if (!provider) return { ok: false, error: "bad_input" };
  const r = region(input.region);
  const key = (input.key ?? "").trim();
  let config: Record<string, string>;
  let secret: string;
  try {
    if (provider === "posthog") {
      const projectId = (input.projectId ?? "").trim();
      if (!/^\d{1,12}$/.test(projectId)) return { ok: false, error: "bad_project" };
      if (!/^ph[a-z]_[A-Za-z0-9_-]{10,}$/.test(key)) return { ok: false, error: "bad_key" };
      await listPostHogCohorts({ region: r, projectId, key });
      config = { region: r, projectId };
      secret = key;
    } else {
      const secretKey = (input.secretKey ?? "").trim();
      if (!/^[A-Za-z0-9]{16,64}$/.test(key) || !/^[A-Za-z0-9]{16,64}$/.test(secretKey)) return { ok: false, error: "bad_key" };
      await listAmplitudeCohorts({ region: r, apiKey: key, secretKey });
      config = { region: r };
      secret = `${key}:${secretKey}`;
    }
  } catch (err) {
    connectFailed(provider, err instanceof FeedbackSyncError ? err.reason : "unreachable", { workspaceId: s.workspace.id, err });
    if (err instanceof FeedbackSyncError && err.reason === "auth") return { ok: false, error: "key_rejected" };
    if (err instanceof FeedbackSyncError && err.reason === "config") return { ok: false, error: "not_found" };
    log.warn("analytics key check failed", { scope: "crumb/cohorts", workspaceId: s.workspace.id, provider, err: String(err) });
    return { ok: false, error: "unreachable" };
  }
  const [conn] = await db.insert(analyticsConnections)
    .values({ workspaceId: s.workspace.id, provider, config, secret: seal(secret) })
    .onConflictDoUpdate({
      target: [analyticsConnections.workspaceId, analyticsConnections.provider],
      set: { config, secret: seal(secret), error: null },
    })
    .returning();
  await auditAs(s.workspace.id, s.user, { action: "analytics.connected", target: { type: "integration", label: ANALYTICS_NAMES[provider] } });
  if (conn) await syncConnection(conn).catch(() => null); // fills the cohort list
  revalidatePath("/settings", "layout");
  return { ok: true };
}

// Cohort links go with it, so its filters stop matching.
export async function disconnectAnalytics(provider: AnalyticsProvider): Promise<CohortResult> {
  const s = await admin(false);
  if (!s.ok) return s;
  await db.delete(analyticsConnections).where(and(eq(analyticsConnections.workspaceId, s.workspace.id), eq(analyticsConnections.provider, provider)));
  await auditAs(s.workspace.id, s.user, { action: "analytics.disconnected", target: { type: "integration", label: ANALYTICS_NAMES[provider] ?? provider } });
  revalidatePath("/settings", "layout");
  return { ok: true };
}

// Pick which cohorts Crumb pulls and offers as a filter. Turning one on pulls it now.
export async function setCohortSelected(cohortId: string, on: boolean): Promise<CohortResult> {
  const s = await admin();
  if (!s.ok) return s;
  const [c] = await db.select().from(cohorts).where(and(eq(cohorts.id, cohortId), eq(cohorts.workspaceId, s.workspace.id)));
  if (!c) return { ok: false, error: "not_found" };
  if (on && !c.selected) {
    const [{ n }] = await db.select({ n: count() }).from(cohorts).where(and(eq(cohorts.workspaceId, s.workspace.id), eq(cohorts.selected, true)));
    if (Number(n) >= MAX_SELECTED) return { ok: false, error: "too_many" };
  }
  await db.update(cohorts).set({ selected: on, ...(on ? {} : { syncedAt: null }) }).where(eq(cohorts.id, c.id));
  if (on) {
    const [conn] = await db.select().from(analyticsConnections).where(eq(analyticsConnections.id, c.connectionId));
    if (conn) await syncConnection(conn).catch(() => null);
  }
  revalidatePath("/settings", "layout");
  return { ok: true };
}

export async function syncCohortsNow(provider: AnalyticsProvider): Promise<CohortResult> {
  const s = await admin();
  if (!s.ok) return s;
  const [conn] = await db.select().from(analyticsConnections).where(and(eq(analyticsConnections.workspaceId, s.workspace.id), eq(analyticsConnections.provider, provider)));
  if (!conn) return { ok: false, error: "not_connected" };
  const r = await syncConnection(conn, { force: true });
  revalidatePath("/settings", "layout");
  return r.ok ? { ok: true } : { ok: false, error: "sync_failed" };
}
