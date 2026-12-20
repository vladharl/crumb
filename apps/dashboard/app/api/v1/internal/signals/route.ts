import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, workspaces, signalSources } from "@crumb/db";
import { integrationsAllowed } from "@/lib/entitlements";
import { sourceDue, syncSignalSource } from "@/lib/signals/sync";
import { mirrorItems } from "@/lib/signals/store";
import { log } from "@/lib/log";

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
  log.info("signals sweep ran", { scope: "crumb/signals", mirrored, sources: results.length });
  return NextResponse.json({ mirrored, sources: results });
}
