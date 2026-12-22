import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { db, workspaces } from "@crumb/db";
import { syncVerdicts } from "@/lib/flow/run";
import { agentOn, runWorkspace, type RunResult } from "@/lib/agent/heartbeat";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// The background reviewer's heartbeat (lib/agent). Every 10 minutes it looks
// over each workspace that has it on and files proposals in Needs you:
//
//   */10 * * * * $HOME/crumb/crumb-cron.sh agent
//
// Same CRUMB_INTERNAL_SWEEP_SECRET auth as the other internal crons. One run
// gets 4 minutes in all. The workspace it visited longest ago goes first, so
// a run cut short never starves the same workspace twice.

const BUDGET_MS = 4 * 60_000;

function secretMatches(provided: string | null, expected: string): boolean {
  if (provided === null) return false;
  const a = Buffer.from(provided), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(req: Request) {
  const secret = process.env.CRUMB_INTERNAL_SWEEP_SECRET;
  if (!secret) return NextResponse.json({ error: "sweep_secret_unset" }, { status: 503 });
  if (!secretMatches(req.headers.get("x-crumb-sweep-secret"), secret)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const deadline = Date.now() + BUDGET_MS;
  const rows = await db.select().from(workspaces)
    .orderBy(sql`(SELECT max(r.started_at) FROM agent_runs r WHERE r.workspace_id = ${workspaces.id}) ASC NULLS FIRST`);
  // How engineers answered the fixes (lib/flow): no model, and for every
  // workspace, whether or not the reviewer is on.
  const verdicts = await syncVerdicts().catch(() => 0);
  const results: RunResult[] = [];
  for (const ws of rows) {
    if (Date.now() > deadline) break;
    if (!agentOn(ws)) continue;
    const r = await runWorkspace(ws, deadline);
    results.push(r);
    // Live AI work is waiting: stop here, the next heartbeat goes on.
    if (r.stopped === "yield") break;
  }
  return NextResponse.json({ ran: results.length, verdicts, results });
}
