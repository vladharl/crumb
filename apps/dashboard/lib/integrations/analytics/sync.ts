import "server-only";
import { isDemo } from "@/lib/demo";
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { db, accountUsers, analyticsConnections, cohortMembers, cohorts, workspaces, type AnalyticsConnection, type Workspace } from "@crumb/db";
import { open } from "@/lib/crypto-at-rest";
import { integrationsAllowed } from "@/lib/entitlements";
import { FeedbackSyncError } from "@/lib/integrations/feedback/types";
import { log } from "@/lib/log";
import { listPostHogCohorts, postHogCohortEmails } from "./posthog";
import { amplitudeCohortEmails, listAmplitudeCohorts } from "./amplitude";
import { REFRESH_MS, type AnalyticsConfig, type AnalyticsProvider, type RemoteCohort } from "./types";

// Pulls each selected cohort's people and links the ones Crumb already knows
// (account_users, by email). Nobody is created: a cohort member who never
// sent feedback has nothing to filter. Runs with the hourly crm-sync cron;
// a cohort is pulled again once REFRESH_MS has passed.

type Client = {
  list(): Promise<RemoteCohort[]>;
  emails(id: string): Promise<{ emails: Set<string>; size: number }>;
};

export function clientFor(conn: Pick<AnalyticsConnection, "provider" | "config" | "secret">): Client | null {
  const cfg = (conn.config ?? {}) as AnalyticsConfig;
  const secret = open(conn.secret);
  if (!secret) return null;
  const region = cfg.region === "eu" ? "eu" : "us";
  if (conn.provider === "posthog") {
    if (!cfg.projectId) return null;
    const a = { region, projectId: cfg.projectId, key: secret } as const;
    return { list: () => listPostHogCohorts(a), emails: id => postHogCohortEmails(a, id) };
  }
  if (conn.provider === "amplitude") {
    const i = secret.indexOf(":");
    if (i < 1) return null;
    const a = { region, apiKey: secret.slice(0, i), secretKey: secret.slice(i + 1) } as const;
    return { list: () => listAmplitudeCohorts(a), emails: id => amplitudeCohortEmails(a, id) };
  }
  return null;
}

export const errorText = (err: unknown): string =>
  err instanceof FeedbackSyncError
    ? err.reason === "auth" ? "The key was refused." : err.reason === "config" ? "The tool answered with something unexpected." : "The tool didn't answer. Crumb tries again next hour."
    : "Sync failed. Crumb tries again next hour.";

// The tool's cohort list, saved. A cohort gone from the tool goes here too.
export async function refreshCohortList(conn: AnalyticsConnection, client: Client): Promise<number> {
  const remote = await client.list();
  for (const c of remote) {
    await db.insert(cohorts)
      .values({ workspaceId: conn.workspaceId, connectionId: conn.id, externalId: c.id, name: c.name, size: c.size })
      .onConflictDoUpdate({ target: [cohorts.connectionId, cohorts.externalId], set: { name: c.name, size: c.size } });
  }
  const keep = remote.map(c => c.id);
  await db.delete(cohorts).where(and(
    eq(cohorts.connectionId, conn.id),
    ...(keep.length ? [notInArray(cohorts.externalId, keep)] : []),
  ));
  return remote.length;
}

// Replace one cohort's members with the requesters these emails match.
export async function writeMembers(workspaceId: string, cohortId: string, emails: Set<string>): Promise<number> {
  const list = [...emails];
  const ids: string[] = [];
  for (let i = 0; i < list.length; i += 5000) {
    const part = list.slice(i, i + 5000);
    const rows = await db.select({ id: accountUsers.id }).from(accountUsers)
      .where(and(eq(accountUsers.workspaceId, workspaceId), inArray(sql`lower(${accountUsers.email})`, part)));
    ids.push(...rows.map(r => r.id));
  }
  await db.transaction(async tx => {
    await tx.delete(cohortMembers).where(eq(cohortMembers.cohortId, cohortId));
    for (let i = 0; i < ids.length; i += 5000) {
      await tx.insert(cohortMembers).values(ids.slice(i, i + 5000).map(accountUserId => ({ cohortId, accountUserId }))).onConflictDoNothing();
    }
  });
  return ids.length;
}

export type CohortSyncResult = { ok: true; cohorts: number; pulled: number } | { ok: false; error: string };

// One connection: the list, then each selected cohort that is due (all of
// them with `force`, from the Sync now button).
export async function syncConnection(conn: AnalyticsConnection, opts: { force?: boolean; now?: Date } = {}): Promise<CohortSyncResult> {
  const now = opts.now ?? new Date();
  const client = clientFor(conn);
  if (!client) return { ok: false, error: "not_connected" };
  let listed = 0;
  try {
    listed = await refreshCohortList(conn, client);
  } catch (err) {
    const error = errorText(err);
    await db.update(analyticsConnections).set({ error }).where(eq(analyticsConnections.id, conn.id));
    log.warn("cohort list failed", { scope: "crumb/cohorts", workspaceId: conn.workspaceId, provider: conn.provider, err: String(err) });
    return { ok: false, error };
  }
  const due = await db.select().from(cohorts).where(and(eq(cohorts.connectionId, conn.id), eq(cohorts.selected, true)));
  let pulled = 0;
  for (const c of due) {
    if (!opts.force && c.syncedAt && now.getTime() - c.syncedAt.getTime() < REFRESH_MS[conn.provider as AnalyticsProvider]) continue;
    try {
      const { emails, size } = await client.emails(c.externalId);
      const matched = await writeMembers(conn.workspaceId, c.id, emails);
      await db.update(cohorts).set({ matched, size, syncedAt: now, error: null }).where(eq(cohorts.id, c.id));
      pulled++;
    } catch (err) {
      await db.update(cohorts).set({ error: errorText(err), syncedAt: now }).where(eq(cohorts.id, c.id));
      log.warn("cohort pull failed", { scope: "crumb/cohorts", workspaceId: conn.workspaceId, provider: conn.provider, err: String(err) });
    }
  }
  await db.update(analyticsConnections).set({ lastSyncedAt: now, error: null }).where(eq(analyticsConnections.id, conn.id));
  return { ok: true, cohorts: listed, pulled };
}

// Every connection whose workspace still has integrations on its plan.
export async function sweepCohorts(): Promise<{ connections: number; pulled: number; failed: number }> {
  const rows = await db.select({ conn: analyticsConnections, ws: workspaces })
    .from(analyticsConnections)
    .innerJoin(workspaces, eq(workspaces.id, analyticsConnections.workspaceId));
  let pulled = 0, failed = 0;
  for (const { conn, ws } of rows) {
    if (isDemo(ws) || !integrationsAllowed(ws as Workspace)) continue;
    const r = await syncConnection(conn);
    if (r.ok) pulled += r.pulled; else failed++;
  }
  return { connections: rows.length, pulled, failed };
}
