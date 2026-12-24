import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { feedbackSlug, feedbackToken } from "@/lib/product-feedback";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET /api/feedback-token: the signed-in teammate's identity for Crumb's own
// feedback widget (components/ProductFeedback). Session cookie only, same
// origin only (no CORS headers). 204 when this deployment has none.
export async function GET() {
  const session = await getSession();
  if (!session) return new NextResponse(null, { status: 401 });
  const token = await feedbackToken(session);
  if (!token) return new NextResponse(null, { status: 204 });
  return NextResponse.json({ workspace: feedbackSlug(), token }, { headers: { "Cache-Control": "no-store" } });
}
