import { NextResponse } from "next/server";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { decideProposal } from "@/lib/agent/decide";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// A teammate's yes or no on a background reviewer proposal, from Needs you.
// Session-authenticated; body {"decision":"yes"|"no"}.
export async function POST(req: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const { workspace, user } = await getActiveSession();
  if (isDemo(workspace)) return NextResponse.json({ error: "demo" }, { status: 403 });
  if (!/^[0-9a-f-]{36}$/i.test(params.id)) return NextResponse.json({ error: "bad_id" }, { status: 400 });
  const body = (await req.json().catch(() => null)) as { decision?: string } | null;
  if (body?.decision !== "yes" && body?.decision !== "no") return NextResponse.json({ error: "bad_decision" }, { status: 400 });
  const r = await decideProposal(workspace, user, params.id, body.decision === "yes");
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.error === "forbidden" ? 403 : r.error === "not_found" ? 404 : 409 });
  return NextResponse.json(r);
}
