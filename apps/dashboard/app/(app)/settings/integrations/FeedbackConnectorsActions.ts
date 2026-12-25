"use server";

import { connectFailed, connectStarted, connectSucceeded } from "@/lib/integrations/connect-log";
import { may } from "@/lib/permissions";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, integrationConnections } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { integrationsAllowed } from "@/lib/entitlements";
import { getFeedbackAdapter, isFeedbackProvider } from "@/lib/integrations/feedback";
import { listConnections, upsertConnection, removeConnection } from "@/lib/integrations/feedback/connections";
import { MANUAL_RUN_BUDGET_MS, syncFeedbackSource } from "@/lib/integrations/feedback/sync";
import {
  DEFAULT_LOOKBACK_DAYS, FeedbackSyncError, LOOKBACK_CHOICES, lookbackStart, vendorBaseUrl, vendorSubdomain,
  type ConnectionConfig, type FeedbackProvider,
} from "@/lib/integrations/feedback/types";
import { takesConnection } from "@/lib/integrations/feedback/in-use";
import type { IngestOutcome } from "@/lib/feedback/ingest";
import { syncIntercomArr } from "@/lib/integrations/feedback/intercom-revenue";
import { syncPendoUsage } from "@/lib/integrations/feedback/pendo-usage";
import { callbackUrlFromHeaders } from "@/lib/integrations/callback-url";
import { zendeskAuthUrl, zendeskRedirectOverride, zendeskSignInReady } from "@/lib/integrations/feedback/zendesk-oauth";
import { validQid, validSurveyId } from "@/lib/integrations/feedback/qualtrics";

// Errors are codes (FeedbackConnectors.tsx words them): unknown_provider,
// forbidden, not_entitled, not_offered, missing_fields, invalid_host, not_connected,
// sync_running, and the sync failures auth | config | transient.
export type ConnectorResult = { ok: true; message?: string } | { ok: false; error: string };

// Flat form fields from the UI → (sealed creds + non-secret config) per
// provider. Hosts are checked here too, so a typo fails at connect time instead
// of on the first sync.
function mapFields(
  provider: FeedbackProvider,
  f: Record<string, string>,
): { accessToken?: string | null; refreshToken?: string | null; config: ConnectionConfig } | { error: string } {
  const v = (k: string) => (f[k] ?? "").trim();
  switch (provider) {
    case "gong":
      if (!v("accessKey") || !v("accessKeySecret")) return { error: "missing_fields" };
      if (v("baseUrl") && !vendorBaseUrl(v("baseUrl"), "api.gong.io")) return { error: "invalid_host" };
      return { accessToken: v("accessKey"), refreshToken: v("accessKeySecret"), config: { baseUrl: v("baseUrl") || undefined } };
    case "zendesk":
      if (!v("subdomain") || !v("email") || !v("apiToken")) return { error: "missing_fields" };
      if (!vendorSubdomain(v("subdomain"))) return { error: "invalid_host" };
      return { accessToken: v("apiToken"), config: { subdomain: v("subdomain"), email: v("email") } };
    case "freshdesk":
      if (!v("domain") || !v("apiKey")) return { error: "missing_fields" };
      if (!vendorSubdomain(v("domain"))) return { error: "invalid_host" };
      return { accessToken: v("apiKey"), config: { domain: v("domain") } };
    case "intercom":
      if (!v("accessToken")) return { error: "missing_fields" };
      return { accessToken: v("accessToken"), config: {} };
    case "freshchat":
      if (!v("baseUrl") || !v("apiToken")) return { error: "missing_fields" };
      if (!vendorBaseUrl(v("baseUrl"), "freshchat.com")) return { error: "invalid_host" };
      return { accessToken: v("apiToken"), config: { baseUrl: v("baseUrl") } };
    case "pendo":
      if (!v("integrationKey")) return { error: "missing_fields" };
      return { accessToken: v("integrationKey"), config: {} };
    case "qualtrics":
      if (!v("datacenter") || !v("apiToken") || !v("surveyId")) return { error: "missing_fields" };
      if (!vendorSubdomain(v("datacenter")) || !validSurveyId(v("surveyId"))) return { error: "invalid_host" };
      if (v("scoreQuestion") && !validQid(v("scoreQuestion"))) return { error: "invalid_host" };
      return {
        accessToken: v("apiToken"),
        config: { datacenter: v("datacenter").toLowerCase(), surveyId: v("surveyId"), scoreQuestion: v("scoreQuestion") || undefined },
      };
    default:
      return { error: "unknown_provider" };
  }
}

// Admins only. Connecting and syncing also need the plan; disconnecting never
// does, so a downgraded workspace can still remove what it connected.
async function gate(needsPlan = true) {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "connections.manage")) return { ok: false as const, error: "forbidden" };
  if (needsPlan && !integrationsAllowed(workspace)) return { ok: false as const, error: "not_entitled" };
  return { ok: true as const, workspace, user };
}

// Where the first sync starts: `days` back from now (one of LOOKBACK_CHOICES,
// else the default), as the ISO cursor the adapters read.
function firstSyncStart(days: number | undefined): Date {
  const choices: readonly number[] = LOOKBACK_CHOICES;
  return lookbackStart(days !== undefined && choices.includes(days) ? days : DEFAULT_LOOKBACK_DAYS);
}

export async function connectFeedbackSource(
  provider: string,
  fields: Record<string, string>,
  lookbackDays?: number,
): Promise<ConnectorResult> {
  if (!isFeedbackProvider(provider)) return { ok: false, error: "unknown_provider" };
  const g = await gate();
  if (!g.ok) return g;
  if (!(await takesConnection(g.workspace.id, provider))) return { ok: false, error: "not_offered" };

  const mapped = mapFields(provider, fields);
  if ("error" in mapped) return { ok: false, error: mapped.error };

  // The start only applies to a new connection; a reconnect keeps its cursor.
  await upsertConnection(g.workspace.id, provider, mapped, firstSyncStart(lookbackDays).toISOString());
  connectSucceeded(provider, "saved", g.workspace.id);
  // Intercom also fills ARR from company monthly spend; start it now rather
  // than at the next hourly run. Never rejects.
  if (provider === "intercom") void syncIntercomArr(g.workspace);
  if (provider === "pendo") void syncPendoUsage(g.workspace);
  revalidatePath("/settings", "layout");
  return { ok: true, message: "Connected. Feedback will sync on the next pull." };
}

// Leaves for Zendesk's own sign-in page. app/api/integrations/zendesk/callback
// finishes the connection.
export async function startZendeskSignIn(subdomain: string, lookbackDays: number): Promise<{ ok: false; error: string }> {
  const g = await gate();
  if (!g.ok) return g;
  if (!zendeskSignInReady()) return { ok: false, error: "unknown_provider" };
  if (!(await takesConnection(g.workspace.id, "zendesk"))) return { ok: false, error: "not_offered" };
  // People paste the whole address.
  const sub = vendorSubdomain(String(subdomain).trim().replace(/^https?:\/\//i, "").replace(/\.zendesk\.com(\/.*)?$/i, ""));
  if (!sub) return { ok: false, error: "invalid_host" };
  const days = (LOOKBACK_CHOICES as readonly number[]).includes(lookbackDays) ? lookbackDays : DEFAULT_LOOKBACK_DAYS;
  await connectStarted(g.workspace.id, g.user, "zendesk");
  redirect(zendeskAuthUrl(g.workspace.id, sub, days, await callbackUrlFromHeaders("zendesk", zendeskRedirectOverride())));
}

// Before a first connect: check the credentials and count what the chosen
// window would pull, on providers that can count in one cheap call. Saves
// nothing. count is null when the provider can't count or didn't answer.
export async function estimateFeedbackBacklog(
  provider: string,
  fields: Record<string, string>,
  lookbackDays: number,
): Promise<{ ok: true; count: number | null } | { ok: false; error: string }> {
  if (!isFeedbackProvider(provider)) return { ok: false, error: "unknown_provider" };
  const g = await gate();
  if (!g.ok) return g;
  if (!(await takesConnection(g.workspace.id, provider))) return { ok: false, error: "not_offered" };

  const mapped = mapFields(provider, fields);
  if ("error" in mapped) return { ok: false, error: mapped.error };
  const adapter = getFeedbackAdapter(provider);
  if (!adapter.count) return { ok: true, count: null };

  // Unsaved, so the creds are plaintext; open() passes those through.
  const creds = {
    workspaceId: g.workspace.id,
    accessToken: mapped.accessToken ?? null,
    refreshToken: mapped.refreshToken ?? null,
    config: mapped.config,
  };
  try {
    return { ok: true, count: await adapter.count(creds, firstSyncStart(lookbackDays)) };
  } catch (err) {
    connectFailed(provider, err instanceof FeedbackSyncError ? err.reason : "transient", { workspaceId: g.workspace.id, err });
    // A refused token or account is worth stopping for; a slow provider isn't.
    if (err instanceof FeedbackSyncError && err.reason !== "transient") return { ok: false, error: err.reason };
    return { ok: true, count: null };
  }
}

export async function disconnectFeedbackSource(provider: string): Promise<ConnectorResult> {
  if (!isFeedbackProvider(provider)) return { ok: false, error: "unknown_provider" };
  const g = await gate(false);
  if (!g.ok) return g;
  await removeConnection(g.workspace.id, provider);
  revalidatePath("/settings", "layout");
  return { ok: true };
}

function syncMessage(o: IngestOutcome, more: boolean): string {
  const parts = ([
    [o.promoted, "added"],
    [o.attached, "merged into existing requests"],
    [o.held, "waiting in the Inbox"],
    [o.dropped, "not product feedback"],
  ] as const).filter(([n]) => n > 0).map(([n, label]) => `${n} ${label}`);
  const done = parts.length ? `Synced: ${parts.join(", ")}.` : "Up to date. Nothing new since the last sync.";
  return more ? `${done} More will sync on the next run.` : done;
}

// Manual one-off pull — handy for testing without waiting for the cron. Kept
// short so the request answers; `more` says the rest comes on the next run.
export async function syncFeedbackNow(provider: string): Promise<ConnectorResult> {
  if (!isFeedbackProvider(provider)) return { ok: false, error: "unknown_provider" };
  const g = await gate();
  if (!g.ok) return g;

  const [conn] = await db
    .select()
    .from(integrationConnections)
    .where(and(eq(integrationConnections.workspaceId, g.workspace.id), eq(integrationConnections.provider, provider)))
    .limit(1);
  if (!conn) return { ok: false, error: "not_connected" };

  const r = await syncFeedbackSource(g.workspace, conn, MANUAL_RUN_BUDGET_MS);
  revalidatePath("/settings", "layout");
  revalidatePath("/inbox");
  if (!r.ok) return { ok: false, error: r.error };
  return { ok: true, message: syncMessage(r.outcome, r.more) };
}

export async function listFeedbackConnections() {
  const { workspace } = await getActiveSession();
  return listConnections(workspace.id);
}
