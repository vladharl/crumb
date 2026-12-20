import { NextResponse } from "next/server";
import { secretMatches } from "@/lib/secret-match";
import { sendDashboards } from "@/lib/dashboards-db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Operator cron: emails the dashboards whose schedule has come up
// (lib/dashboards-db.ts). Run it hourly; each dashboard goes out at most
// once a day (daily) or once a week (weekly), however often it runs.
// Same auth as the other internal endpoints.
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
  return NextResponse.json(await sendDashboards());
}
