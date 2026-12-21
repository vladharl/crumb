import { NextResponse } from "next/server";
import { routeForHost } from "@/lib/custom-domain";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// host -> { slug, home } for middleware.ts, which runs on the edge runtime
// and can't reach the database itself. Answers only for active custom
// domains; what it returns (a slug and which public page is on) is already
// public at /<slug>/….
export async function GET(req: Request) {
  const host = new URL(req.url).searchParams.get("host") ?? "";
  const route = host ? await routeForHost(host) : null;
  return NextResponse.json({ route }, { headers: { "cache-control": "no-store" } });
}
