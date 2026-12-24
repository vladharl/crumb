import { isCloud } from "@/lib/tier";
import { NextResponse } from "next/server";
import { secretMatches } from "@/lib/secret-match";
import { parseLineAddress, verifyLineToken } from "@/lib/inbound-address";
import { extractSender, extractSenderName, normalizeMessageId, stripQuotedTail } from "@/lib/inbound-text";
import { lineWorkspace } from "@/lib/line/engine";
import { handleLineEmail } from "@/lib/line/email";
import { callerIpFromRequest, checkRateLimitAsync, tooManyRequests } from "@/lib/rate-limit";
import { LIMITS } from "@/lib/validation";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// ─── POST /api/v1/inbound/line ─────────────────────────────────
// Crumb Line by email (lib/line/email.ts). The mail provider posts each email
// sent to `talk+<slug>.<token>@<CRUMB_INBOUND_DOMAIN>`, in the same JSON shape
// as /api/v1/inbound/reply, plus optional `headers` (an object of the email's
// headers, used to skip auto-replies). Same bearer secret. Always 200 for a
// message it chose not to answer, so the provider doesn't retry it.

type Payload = {
  to?: string | string[];
  from?: string;
  text?: string;
  subject?: string;
  message_id?: string;
  messageId?: string;
  headers?: Record<string, string>;
};

function authorized(req: Request): boolean {
  const required = process.env.CRUMB_INBOUND_SECRET?.trim();
  if (!required) return !isCloud(); // self-host may leave it out, Cloud may not
  const auth = req.headers.get("authorization");
  if (!auth || !auth.startsWith("Bearer ")) return false;
  return secretMatches(auth.slice(7).trim(), required);
}

export async function POST(req: Request) {
  const rl = await checkRateLimitAsync(`inbound:${callerIpFromRequest(req)}`, { capacity: 120, refillPerSec: 2 });
  if (!rl.ok) return tooManyRequests(rl.retryAfterSeconds);
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  let payload: Payload;
  try { payload = (await req.json()) as Payload; } catch { return NextResponse.json({ error: "bad_json" }, { status: 400 }); }

  const to = (Array.isArray(payload.to) ? payload.to : [payload.to ?? ""]).map(a => ({ raw: a, parsed: parseLineAddress(a) })).find(a => a.parsed);
  if (!to?.parsed) return NextResponse.json({ error: "no_line_address" }, { status: 400 });
  if (!verifyLineToken(to.parsed.slug, to.parsed.token)) return NextResponse.json({ error: "invalid_token" }, { status: 403 });

  const ws = await lineWorkspace(to.parsed.slug);
  // Crumb Line off (or no such workspace): drop it quietly.
  if (!ws) return NextResponse.json({ ok: true, accepted: false, reason: "line_off" });

  const fromEmail = extractSender(payload.from);
  if (!fromEmail) return NextResponse.json({ error: "no_sender" }, { status: 400 });
  // Never answer ourselves: a reply that bounced back to a Crumb address.
  if (/^(talk|reply|inbox)\+/i.test(fromEmail)) return NextResponse.json({ ok: true, accepted: false, reason: "auto" });

  const result = await handleLineEmail(ws, {
    fromEmail,
    fromName: extractSenderName(payload.from),
    subject: payload.subject?.slice(0, 300) ?? null,
    text: stripQuotedTail(payload.text ?? "").slice(0, LIMITS.reply),
    messageId: normalizeMessageId(payload.message_id ?? payload.messageId),
    headers: payload.headers && typeof payload.headers === "object" ? payload.headers : null,
    replyTo: (to.raw.match(/<([^>]+)>/)?.[1] ?? to.raw).trim(),
  });
  return NextResponse.json({ ok: true, ...result });
}
