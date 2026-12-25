import { isDemo } from "@/lib/demo";
import { NextResponse } from "next/server";
import { getActiveSession } from "@/lib/server";
import { askAny } from "@/lib/ai/ask-any";
import { askDemo } from "@/lib/ask-demo";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Cloud-only "Ask" endpoint. Lives under ee/ so it's overlaid into app/ on
// cloud builds and stripped on community (404 on self-host). One smart box: the
// lib (lib/ai/ask-any) sends each question to the feedback or the usage engine and
// checks the plan and the monthly limit.

export async function POST(req: Request) {
  const { workspace, user } = await getActiveSession();
  let body: { question?: unknown } = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const question = typeof body.question === "string" ? body.question : "";
  if (!question.trim()) return NextResponse.json({ error: "empty" }, { status: 400 });

  // The public demo never calls the model: it answers the suggested questions only.
  if (isDemo(workspace)) {
    const a = await askDemo(workspace.id, question);
    return a ? NextResponse.json(a) : NextResponse.json({ error: "demo_question" }, { status: 403 });
  }

  const r = await askAny(workspace, user, question);
  if (r.ok) return NextResponse.json({ answer: r.answer, citations: r.citations, metric: r.metric, windowDays: r.windowDays });
  const status = r.error === "ai_cap_reached" ? 429 : r.error === "not_entitled" ? 403 : 400;
  return NextResponse.json({ error: r.error }, { status });
}
