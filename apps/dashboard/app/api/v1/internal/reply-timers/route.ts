import { NextResponse } from "next/server";
import { secretMatches } from "@/lib/secret-match";
import { sweepReplyTimers } from "@/lib/reply-timers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Operator cron for queue first-reply reminders (lib/reply-timers.ts). Same
// auth as the other sweeps. Run it every 15 minutes; ?dry=1 only counts.
//
//   curl -X POST -H "X-Crumb-Sweep-Secret: $CRUMB_INTERNAL_SWEEP_SECRET" \
//     "https://your-crumb-host/api/v1/internal/reply-timers?dry=1"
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
  const dryRun = new URL(req.url).searchParams.get("dry") === "1";
  return NextResponse.json(await sweepReplyTimers({ dryRun }));
}
