import { NextResponse } from "next/server";
import { getActiveSession } from "@/lib/server";
import { loadNeedsYou } from "@/lib/needs-you";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// What waits on the signed-in teammate (lib/needs-you.ts), for the shell's
// counts and strips to refresh between page loads. Session-authenticated.
export async function GET() {
  const { workspace, user } = await getActiveSession();
  return NextResponse.json({ items: await loadNeedsYou(workspace, user) });
}
