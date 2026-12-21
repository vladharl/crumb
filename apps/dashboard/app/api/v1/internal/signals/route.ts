import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, workspaces, signalSources } from "@crumb/db";
import { integrationsAllowed } from "@/lib/entitlements";
import { sourceDue, syncSignalSource } from "@/lib/signals/sync";
import { mirrorItems } from "@/lib/signals/store";
import { log } from "@/lib/log";
import { sql } from "drizzle-orm";
import { processWorkspace, signalsAiReady } from "@/lib/signals/process";
import { runQueuedEval } from "@/lib/signals/eval";
import { runAlerts } from "@/lib/signals/spikes";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Signals cron: copy recent requests into signals, then pull every signal
// source that is due (App Store, TestFlight, Google Play; each at most every
// 30 minutes, failures back off). Run every 5 minutes:
//
//   */5 * * * * $HOME/crumb/crumb-cron.sh signals
//
// Same CRUMB_INTERNAL_SWEEP_SECRET auth as the other internal crons.

function secretMatches(provided: string | null, expected: string): boolean {
  if (provided === null) return false;
  const a = Buffer.from(provided), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(req: Request) {
  const secret = process.env.CRUMB_INTERNAL_SWEEP_SECRET;
  if (!secret) return NextResponse.json({ error: "sweep_secret_unset" }, { status: 503 });
  if (!secretMatches(req.headers.get("x-crumb-sweep-secret"), secret)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  // Two days back, so a missed run or a slow request never falls through.
  const mirrored = await mirrorItems(new Date(Date.now() - 2 * 86_400_000));

  const rows = await db.select({ src: signalSources, ws: workspaces }).from(signalSources)
    .innerJoin(workspaces, eq(workspaces.id, signalSources.workspaceId));
  const results: Array<Record<string, unknown>> = [];
  for (const { src, ws } of rows) {
    if (!integrationsAllowed(ws) || !sourceDue(src)) continue;
    const r = await syncSignalSource(src.id);
    results.push({ workspace: ws.slug, kind: src.kind, source: src.name, ...r });
  }
  // Crumb AI (Cloud): embed, place, read and find topics, within a shared
  // 4-minute budget so runs 5 minutes apart never overlap.
  const deadline = Date.now() + 4 * 60_000;
  const due = await db.select().from(workspaces).where(sql`EXISTS (
    SELECT 1 FROM signals s WHERE s.workspace_id = ${workspaces.id} AND (s.embedded_at IS NULL OR s.read_at IS NULL OR s.topic_id IS NULL)
      AND s.created_at >= now() - interval '60 days')`);
  const ai: Array<Record<string, unknown>> = [];
  for (const ws of due) {
    const left = deadline - Date.now();
    if (left < 10_000) break;
    if (!signalsAiReady(ws)) continue;
    const r = await processWorkspace(ws, Math.min(left, 90_000)).catch(err => {
      log.error("signals processing failed", { scope: "crumb/signals", workspaceId: ws.id, err: String(err) });
      return null;
    });
    if (r) ai.push({ workspace: ws.slug, ...r });
  }
  // Spike alerts, every run, on what was just sorted.
  const alerts = await runAlerts().catch(err => { log.error("signal alerts failed", { scope: "crumb/signals", err: String(err) }); return null; });
  // Gold-set tests teammates uploaded, one per workspace per run.
  const evalWs = await db.select().from(workspaces).where(sql`EXISTS (
    SELECT 1 FROM signal_evals e WHERE e.workspace_id = ${workspaces.id}
      AND (e.status = 'queued' OR (e.status = 'running' AND e.started_at < now() - interval '15 minutes')))`);
  const evals: Array<Record<string, unknown>> = [];
  for (const ws of evalWs) {
    const left = deadline - Date.now();
    if (left < 10_000) break;
    evals.push({ workspace: ws.slug, result: await runQueuedEval(ws, Math.min(left, 120_000)) });
  }
  log.info("signals sweep ran", { scope: "crumb/signals", mirrored, sources: results.length, ai: ai.length, evals: evals.length });
  return NextResponse.json({ mirrored, sources: results, ai, alerts, evals });
}
