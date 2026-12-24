import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { and, eq, inArray, isNotNull, or } from "drizzle-orm";
import { db, integrationConnections, workspaces } from "@crumb/db";
import type { CrmProvider } from "@/lib/integrations/crm";
import { syncCrmAccounts, type SyncResult } from "@/lib/integrations/crm/sync";
import { syncStripeArr, type BillingSyncResult } from "@/lib/integrations/billing/sync";
import { syncIntercomArr, type IntercomArrResult } from "@/lib/integrations/feedback/intercom-revenue";
import { sweepCohorts } from "@/lib/integrations/analytics/sync";
import { syncPendoUsage, type PendoUsageResult } from "@/lib/integrations/feedback/pendo-usage";
import { sweepGainsight } from "@/lib/success-sync";
import { syncCrumbCustomers } from "@/lib/crumb-customers";
import { log } from "@/lib/log";
import { isDemo } from "@/lib/demo";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Operator-facing CRM refresh (feature 1). Pulls accounts + ARR for every
// workspace with a connected CRM, and ARR from each connected Stripe and
// from Intercom's company monthly spend where Intercom is connected, and
// product analytics cohorts (lib/integrations/analytics), Gainsight health and
// renewal, and Pendo account usage. Also Crumb's own customers, into the
// workspace that collects feedback about Crumb (lib/crumb-customers). Shares the CRUMB_INTERNAL_SWEEP_SECRET auth
// with the replay-sweep cron — no vendor-user context for a cron job.
//
//   curl -X POST -H "X-Crumb-Sweep-Secret: $CRUMB_INTERNAL_SWEEP_SECRET" \
//     https://your-crumb-host/api/v1/internal/crm-sync
//
// 503 until the secret is set, so a misconfigured cron is loud, not silent.
// Each sync pages through the whole CRM, so a run can take minutes on big
// portals. Workspaces whose plan no longer includes integrations come back
// as plan_required (paused) without calling the CRM; a sync that stopped
// partway is logged here and shown on that workspace's settings card.

function secretMatches(provided: string | null, expected: string): boolean {
  if (provided === null) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function POST(req: Request) {
  const secret = process.env.CRUMB_INTERNAL_SWEEP_SECRET;
  if (!secret) {
    return NextResponse.json(
      { error: "sweep_secret_unset", hint: "Set CRUMB_INTERNAL_SWEEP_SECRET to enable this endpoint." },
      { status: 503 },
    );
  }
  if (!secretMatches(req.headers.get("x-crumb-sweep-secret"), secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const crumbCustomers = await syncCrumbCustomers().catch(err => {
    log.error("crumb customers sync failed", { scope: "crumb/customers", err });
    return null;
  });

  const rows = await db
    .select()
    .from(workspaces)
    .where(or(
      isNotNull(workspaces.hubspotAccessToken),
      isNotNull(workspaces.salesforceAccessToken),
      isNotNull(workspaces.billingStripeKey),
    ));

  const results: Array<{ workspace: string; provider: CrmProvider } & SyncResult> = [];
  const billing: Array<{ workspace: string } & BillingSyncResult> = [];
  for (const ws of rows) {
    if (ws.hubspotAccessToken) results.push({ workspace: ws.slug, provider: "hubspot", ...(await syncCrmAccounts(ws, "hubspot")) });
    if (ws.salesforceAccessToken) results.push({ workspace: ws.slug, provider: "salesforce", ...(await syncCrmAccounts(ws, "salesforce")) });
    // After the CRM, so a CRM that fills ARR first keeps it.
    if (ws.billingStripeKey) billing.push({ workspace: ws.slug, ...(await syncStripeArr(ws)) });
  }
  // Intercom last: it ranks lowest, so it only fills what nothing else did.
  const intercomRows = await db
    .select({ id: integrationConnections.workspaceId })
    .from(integrationConnections)
    .where(and(eq(integrationConnections.provider, "intercom"), eq(integrationConnections.status, "active")));
  const intercomWs = intercomRows.length
    ? await db.select().from(workspaces).where(inArray(workspaces.id, intercomRows.map((r) => r.id)))
    : [];
  const intercom: Array<{ workspace: string } & IntercomArrResult> = [];
  for (const ws of intercomWs) if (!isDemo(ws)) intercom.push({ workspace: ws.slug, ...(await syncIntercomArr(ws)) });

  // Product analytics cohorts (PostHog, Amplitude): who a requester is by what they do.
  const cohorts = await sweepCohorts().catch(err => {
    log.warn("cohort sweep failed", { scope: "crumb/cohorts", err: String(err) });
    return { connections: 0, pulled: 0, failed: 0 };
  });

  // Customer success context: Gainsight health/renewal/risk, Pendo usage.
  const gainsight = await sweepGainsight().catch(err => {
    log.warn("gainsight sweep failed", { scope: "crumb/gainsight", err: String(err) });
    return [];
  });
  const pendoRows = await db
    .select({ id: integrationConnections.workspaceId })
    .from(integrationConnections)
    .where(and(eq(integrationConnections.provider, "pendo"), eq(integrationConnections.status, "active")));
  const pendoWs = pendoRows.length
    ? await db.select().from(workspaces).where(inArray(workspaces.id, pendoRows.map((r) => r.id)))
    : [];
  const pendo: Array<{ workspace: string } & PendoUsageResult> = [];
  for (const ws of pendoWs) if (!isDemo(ws)) pendo.push({ workspace: ws.slug, ...(await syncPendoUsage(ws)) });

  const billingFailed = billing.filter((b) => !b.ok && b.error !== "plan_required");
  if (billingFailed.length) {
    log.warn("crm-sync cron: some Stripe syncs didn't complete", {
      scope: "crumb/stripe",
      failed: billingFailed.map((b) => ({ workspace: b.workspace, error: b.ok ? null : b.error })),
    });
  }

  const upserted = results.reduce((n, r) => n + r.upserted, 0);
  const failed = results.filter((r) => !r.ok && r.error !== "plan_required");
  const paused = results.filter((r) => !r.ok && r.error === "plan_required").length;
  if (failed.length) {
    log.warn("crm-sync cron: some syncs didn't complete", {
      scope: "crumb/crm",
      failed: failed.map((r) => ({ workspace: r.workspace, provider: r.provider, error: r.ok ? null : r.error })),
    });
  }
  log.info("crm-sync cron ran", { scope: "crumb/crm", workspaces: rows.length, upserted, failed: failed.length, paused });
  return NextResponse.json({ workspaces: rows.length, upserted, failed: failed.length, paused, results, billing, intercom, cohorts, gainsight, pendo, crumbCustomers });
}
