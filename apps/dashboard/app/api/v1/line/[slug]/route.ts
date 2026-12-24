import { NextResponse } from "next/server";
import { z } from "zod";
import { callerIpFromRequest, checkRateLimitAsync, tooManyRequests } from "@/lib/rate-limit";
import { conversationByToken, customerSays, lineWorkspace, openConversation, publicTranscript } from "@/lib/line/engine";
import { MAX_MESSAGE } from "@/lib/line/config";
import { log } from "@/lib/log";
import { isDemo } from "@/lib/demo";
import { demoTalk } from "@/lib/line/demo";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// ─── /api/v1/line/<slug> ──────────────────────────────────────
// The web channel of Crumb Line: the no-login chat page (/<slug>/talk) and the
// widget's chat mode talk to the assistant here. No account: the conversation
// is resumed by the token the first answer hands out, which the browser keeps.
//   POST { token?, text?, lang?, name?, business? } → { token, status, messages }
//   GET  ?token=…                                     → { status, messages }
// 404 while the workspace has Crumb Line off.

const Body = z.object({
  token: z.string().max(100).optional(),
  text: z.string().max(MAX_MESSAGE).optional(),
  lang: z.string().max(16).optional(),
  name: z.string().max(80).optional(),
  business: z.string().max(120).optional(),
});

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "600",
};

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: CORS });

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function GET(req: Request, props: { params: Promise<{ slug: string }> }) {
  const params = await props.params;
  const rl = await checkRateLimitAsync(`line-get:${callerIpFromRequest(req)}`, { capacity: 120, refillPerSec: 2 });
  if (!rl.ok) return tooManyRequests(rl.retryAfterSeconds);
  const ws = await lineWorkspace(params.slug);
  if (!ws) return json({ error: "not_found" }, 404);
  const token = new URL(req.url).searchParams.get("token") ?? "";
  const conv = await conversationByToken(ws.id, token);
  if (!conv) return json({ error: "not_found" }, 404);
  return json({ status: publicStatus(conv.status), messages: await publicTranscript(conv) });
}

export async function POST(req: Request, props: { params: Promise<{ slug: string }> }) {
  const params = await props.params;
  const ip = callerIpFromRequest(req);
  const rl = await checkRateLimitAsync(`line:${ip}`, { capacity: 20, refillPerSec: 0.2 });
  if (!rl.ok) return tooManyRequests(rl.retryAfterSeconds);
  const ws = await lineWorkspace(params.slug);
  if (!ws) return json({ error: "not_found" }, 404);

  let input: z.infer<typeof Body>;
  try { input = Body.parse(await req.json()); } catch { return json({ error: "invalid_body" }, 400); }

  // The public demo: an answer that says what would happen, nothing stored
  // and no AI used, so one visitor's words never show to the next.
  if (isDemo(ws)) return json(demoTalk(ws.name, input.text, input.lang));

  let token = input.token ?? "";
  let conv = token ? await conversationByToken(ws.id, token) : null;
  if (!conv) {
    const opened = await openConversation(ws, "web", { lang: input.lang, visitor: { name: input.name, business: input.business } });
    conv = opened.conversation;
    token = opened.token;
  }
  const text = input.text?.trim();
  if (text) {
    try {
      conv = (await customerSays(ws, conv, text)).conversation;
    } catch (e) {
      log.error("line turn failed", { scope: "crumb/line", error: String(e) });
      return json({ error: "server_error" }, 500);
    }
  }
  return json({ token, status: publicStatus(conv.status), messages: await publicTranscript(conv) });
}

// What the visitor's page shows: the assistant is answering, or a person is.
function publicStatus(s: string): "assistant" | "person" | "closed" {
  return s === "human" ? "person" : s === "closed" ? "closed" : "assistant";
}
