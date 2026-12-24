import { may } from "@/lib/permissions";
import { NextResponse } from "next/server";
import { resolveApiKey } from "@/lib/api-keys";
import { callerIpFromRequest, checkRateLimitAsync, tooManyRequests } from "@/lib/rate-limit";
import { deleteSubject, exportSubject, findSubject, normalizeSubject, subjectHash } from "@/lib/privacy/subject";
import { recordAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Data subject requests by API key (docs/API.md, "Privacy").
//   GET    /api/v1/privacy/subject?email=…            what Crumb holds, as counts
//   GET    /api/v1/privacy/subject?email=…&export=1   all of it as JSON
//   DELETE /api/v1/privacy/subject?email=…            erase it, with the counts
// Bearer: a workspace API key whose owner is an admin (the role is read live,
// as for every key). Server to server only: no CORS.

async function auth(req: Request) {
  const raw = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null;
  const key = await resolveApiKey(raw);
  if (!key) return { res: NextResponse.json({ error: "unauthorized" }, { status: 401 }) };
  if (!may(key, "security.manage")) return { res: NextResponse.json({ error: "admin_only" }, { status: 403 }) };
  const rl = await checkRateLimitAsync(`privacy:${key.workspaceId}:${callerIpFromRequest(req)}`, { capacity: 30, refillPerSec: 0.5 });
  if (!rl.ok) return { res: tooManyRequests(rl.retryAfterSeconds) };
  const email = normalizeSubject(new URL(req.url).searchParams.get("email") ?? "");
  if (!email) return { res: NextResponse.json({ error: "invalid_email" }, { status: 400 }) };
  return { key, email };
}

export async function GET(req: Request) {
  const a = await auth(req);
  if ("res" in a) return a.res;
  if (new URL(req.url).searchParams.get("export") === "1") {
    const data = await exportSubject(a.key.workspaceId, a.email);
    await recordAudit(a.key.workspaceId, {
      action: "data_request.exported", actor: { type: "api_key", id: a.key.apiKeyId, label: a.key.name },
      target: { type: "person", label: subjectHash(a.email).slice(0, 12) }, ip: callerIpFromRequest(req),
    });
    return NextResponse.json(data);
  }
  return NextResponse.json(await findSubject(a.key.workspaceId, a.email));
}

export async function DELETE(req: Request) {
  const a = await auth(req);
  if ("res" in a) return a.res;
  const r = await deleteSubject(a.key.workspaceId, a.email, { apiKeyId: a.key.apiKeyId });
  await recordAudit(a.key.workspaceId, {
    action: "data_request.erased", actor: { type: "api_key", id: a.key.apiKeyId, label: a.key.name },
    target: { type: "person", label: subjectHash(a.email).slice(0, 12) }, meta: { counts: r.counts }, ip: callerIpFromRequest(req),
  });
  return NextResponse.json({ deleted: r.counts, backup_window_days: r.backupWindowDays });
}
