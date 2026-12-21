import { NextResponse } from "next/server";
import { cors, fail, preflight, resolveCustomer } from "@/lib/public-api";
import { callerIpFromRequest, checkRateLimitAsync, tooManyRequests } from "@/lib/rate-limit";
import { parseJsonBody, reactionSchema } from "@/lib/validation";
import { recordReaction } from "@/lib/reactions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// ─── POST /api/v1/reactions ────────────────────────────────────
// A one-tap thumbs up or down from the mobile SDKs, on a screen or feature
// (`target`), with an optional comment. Auth like the rest of the public
// API (widget token, or workspace_slug + email on self-host). Lands in
// Signals as kind "reaction". A resend with the same client_ref is the same
// reaction (200, duplicate: true).

export function OPTIONS() {
  return preflight();
}

export async function POST(req: Request) {
  const rl = await checkRateLimitAsync(`reactions:${callerIpFromRequest(req)}`);
  if (!rl.ok) return tooManyRequests(rl.retryAfterSeconds);

  const parsed = await parseJsonBody(req, reactionSchema);
  if (!parsed.ok) return fail(parsed.status, parsed.error);
  const d = parsed.data;

  const r = await resolveCustomer(req, {
    workspaceSlug: d.workspace_slug ?? null,
    email: d.account_user_email ?? null,
    accountName: d.account_name ?? null,
    userName: d.account_user_name ?? null,
  });
  if (!r.ok) return fail(r.status, r.error);
  if (r.ctx.user.blockedAt) return fail(403, "submitter_blocked");

  const wsRl = await checkRateLimitAsync(`reactions:ws:${r.ctx.workspace.id}`, { capacity: 600, refillPerSec: 10 });
  if (!wsRl.ok) return tooManyRequests(wsRl.retryAfterSeconds);

  const res = await recordReaction({
    workspaceId: r.ctx.workspace.id,
    accountId: r.ctx.user.accountId,
    accountUserId: r.ctx.user.id,
    author: r.ctx.user.name ?? null,
    target: d.target,
    reaction: d.reaction,
    comment: d.comment || undefined,
    clientRef: d.client_ref,
    context: d.context,
  });
  return cors(NextResponse.json({ id: res.id, ...(res.duplicate ? { duplicate: true } : {}) }, { status: res.duplicate ? 200 : 201 }));
}
