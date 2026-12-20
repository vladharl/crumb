import { NextResponse } from "next/server";
import { secretMatches } from "@/lib/secret-match";
import { runNotices } from "@/lib/notices/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

// Operator cron: sends the next batch of every open mass notice
// (lib/notices/db.ts) under each workspace's per-minute rate. Run it every
// minute. Same auth as the other internal endpoints.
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
  return NextResponse.json(await runNotices());
}
