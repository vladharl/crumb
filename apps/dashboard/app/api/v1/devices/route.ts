import { NextResponse } from "next/server";
import { cors, fail, preflight, resolveCustomer } from "@/lib/public-api";
import { callerIpFromRequest, checkRateLimitAsync, tooManyRequests } from "@/lib/rate-limit";
import { deviceSchema, parseJsonBody } from "@/lib/validation";
import { forgetDevice, registerDevice } from "@/lib/push";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// ─── /api/v1/devices ───────────────────────────────────────────
// The mobile SDKs: this phone hears about replies to the caller's requests
// (POST), and no longer does (DELETE, at sign-out). Auth like the rest of the
// public API. The token is the one the app got from Firebase.

export function OPTIONS() {
  return preflight();
}

async function handle(req: Request, keep: boolean) {
  const rl = await checkRateLimitAsync(`devices:${callerIpFromRequest(req)}`, { capacity: 60, refillPerSec: 1 });
  if (!rl.ok) return tooManyRequests(rl.retryAfterSeconds);
  const parsed = await parseJsonBody(req, deviceSchema);
  if (!parsed.ok) return fail(parsed.status, parsed.error);
  const d = parsed.data;
  if (keep && !d.platform) return fail(400, "invalid_platform");

  const r = await resolveCustomer(req, {
    workspaceSlug: d.workspace_slug ?? null,
    email: d.account_user_email ?? null,
    accountName: d.account_name ?? null,
    userName: d.account_user_name ?? null,
  });
  if (!r.ok) return fail(r.status, r.error);
  const { workspace, user } = r.ctx;
  if (keep) await registerDevice({ workspaceId: workspace.id, accountUserId: user.id, token: d.token, platform: d.platform!, locale: d.locale ?? null });
  else await forgetDevice(workspace.id, user.id, d.token);
  return cors(NextResponse.json({ ok: true }));
}

export const POST = (req: Request) => handle(req, true);
export const DELETE = (req: Request) => handle(req, false);
