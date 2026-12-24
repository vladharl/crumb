import { may } from "@/lib/permissions";
import { NextResponse } from "next/server";
import { bearerFromRequest, resolveApiKey } from "@/lib/api-keys";
import { checkRateLimitAsync, tooManyRequests } from "@/lib/rate-limit";
import { auditJson, listAudit } from "@/lib/audit";
import { hasScope } from "@/lib/api-scopes";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET /api/v1/audit-events?after_seq=N&limit=500
// The security log in order, for a SIEM that pulls. Keep the last `seq` you
// saw and pass it back as after_seq. Auth: an API key with the admin scope
// whose creator is an admin.
export async function GET(req: Request) {
  const key = await resolveApiKey(bearerFromRequest(req));
  if (!key) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
  if (!may(key, "security.manage") || !hasScope(key, "admin")) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const rl = await checkRateLimitAsync(`audit:${key.apiKeyId}`, { capacity: 60, refillPerSec: 1 });
  if (!rl.ok) return tooManyRequests(rl.retryAfterSeconds);

  const url = new URL(req.url);
  const after = Math.max(0, Math.floor(Number(url.searchParams.get("after_seq") ?? 0)) || 0);
  const limit = Math.min(1000, Math.max(1, Math.floor(Number(url.searchParams.get("limit") ?? 500)) || 500));
  const rows = await listAudit(key.workspaceId, { afterSeq: after, limit });
  const events = rows.map(auditJson);
  return NextResponse.json({ events, next_after_seq: events.length ? events[events.length - 1]!.seq : after, has_more: rows.length === limit });
}
