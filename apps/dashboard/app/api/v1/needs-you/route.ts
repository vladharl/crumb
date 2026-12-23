import { NextResponse } from "next/server";
import { getActiveSession } from "@/lib/server";
import { countNeedsReply, loadNeedsYou } from "@/lib/needs-you";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// What waits on the signed-in teammate (lib/needs-you.ts), for the shell's
// counts and strips to refresh between page loads. Session-authenticated.
export async function GET() {
  const { workspace, user } = await getActiveSession();
  const [items, needsReply] = await Promise.all([loadNeedsYou(workspace, user), countNeedsReply(workspace.id, user.id)]);
  return NextResponse.json({ items, needsReply });
}
