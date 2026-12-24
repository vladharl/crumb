import { NextResponse } from "next/server";
import { cors, fail, preflight, resolveCustomer } from "@/lib/public-api";
import { callerIpFromRequest, checkRateLimitAsync, tooManyRequests } from "@/lib/rate-limit";
import { AUDIO_TYPE, draftVoiceNote } from "@/lib/voice";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function OPTIONS() {
  return preflight();
}

// Two minutes of speech is well under 2 MB in every format the widget and the
// SDKs record; this leaves room for a WAV.
const MAX_BYTES = 10 * 1024 * 1024;
// The proxy in front of Crumb gives up at about 100 seconds. Answer before it.
const PATIENCE_MS = 85_000;

const STATUS = { voice_unavailable: 409, no_speech: 422, voice_failed: 502 } as const;

// ─── POST /api/v1/voice-drafts ─────────────────────────────────
// A recording in (multipart, one `file` field), a filled-in feedback form out:
// { type, title, body }. The customer reads it, changes what they like and
// sends it with POST /api/v1/items. Nothing is stored here, the audio included.
// Auth: as POST /api/v1/uploads.
export async function POST(req: Request) {
  const rl = await checkRateLimitAsync(`voice:${callerIpFromRequest(req)}`, { capacity: 20, refillPerSec: 0.2 });
  if (!rl.ok) return tooManyRequests(rl.retryAfterSeconds);

  const form = await req.formData().catch(() => null);
  if (!form) return fail(400, "bad_multipart");
  const r = await resolveCustomer(req, {
    workspaceSlug: form.get("workspace_slug")?.toString() ?? null,
    email: form.get("account_user_email")?.toString() ?? null,
    accountName: form.get("account_name")?.toString() ?? null,
    userName: form.get("account_user_name")?.toString() ?? null,
  });
  if (!r.ok) return fail(r.status, r.error);
  // One person can't use up the workspace's AI allowance: six in a row, then
  // one a minute.
  const own = await checkRateLimitAsync(`voice:u:${r.ctx.user.id}`, { capacity: 6, refillPerSec: 1 / 60 });
  if (!own.ok) return tooManyRequests(own.retryAfterSeconds);

  const file = form.get("file");
  if (!(file instanceof File)) return fail(400, "missing_file");
  if (file.size <= 0) return fail(400, "empty_file");
  if (file.size > MAX_BYTES) return fail(413, "file_too_large");
  if (!AUDIO_TYPE.test(file.type)) return fail(415, "unsupported_type");
  // Marked as spam: POST /items would turn them away too.
  if (r.ctx.user.blockedAt) return fail(403, "submitter_blocked");

  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<{ ok: false; error: "voice_failed" }>(res => { timer = setTimeout(() => res({ ok: false, error: "voice_failed" }), PATIENCE_MS); });
  const out = await Promise.race([
    draftVoiceNote(r.ctx.workspace, Buffer.from(await file.arrayBuffer()), file.type, (file.name || "voice-note").slice(0, 255)),
    late,
  ]);
  clearTimeout(timer);
  if (!out.ok) return fail(STATUS[out.error], out.error);
  return cors(NextResponse.json(out.draft));
}
