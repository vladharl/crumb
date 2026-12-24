import { NextResponse } from "next/server";
import { bearerFromRequest, resolveApiKey } from "@/lib/api-keys";
import { hasScope } from "@/lib/api-scopes";
import { errorStatus, matchRoute, openApiDoc, pathKnown, queryArgs, routeScope, runRoute } from "@/lib/api-v2";
import { checkRateLimitAsync, tooManyRequests } from "@/lib/rate-limit";
import { originFromHeaders } from "@/lib/origin";
import { log } from "@/lib/log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// /api/v2/* : the REST API (lib/api-v2). GET /api/v2/openapi.json needs no key.

const json = (status: number, body: unknown, headers?: Record<string, string>) => NextResponse.json(body, { status, headers });

async function handle(req: Request, segs: string[]): Promise<Response> {
  const method = req.method.toUpperCase();
  if (method === "GET" && segs.length === 1 && segs[0] === "openapi.json") {
    const origin = new URL(req.url).origin;
    return json(200, openApiDoc(origin), { "cache-control": "public, max-age=300" });
  }
  const m = matchRoute(method, segs);
  if (!m) return pathKnown(segs) ? json(405, { error: "method_not_allowed" }) : json(404, { error: "not_found" });

  const key = await resolveApiKey(bearerFromRequest(req));
  if (!key) return json(401, { error: "unauthorized" }, { "WWW-Authenticate": "Bearer" });
  const need = routeScope(m.route);
  if (!hasScope(key, need)) return json(403, { error: "forbidden", message: `This key lacks the ${need} scope.` });

  const rl = await checkRateLimitAsync(`v2:${key.apiKeyId}`, { capacity: 120, refillPerSec: 2 });
  if (!rl.ok) return tooManyRequests(rl.retryAfterSeconds);

  let args: Record<string, unknown>;
  if (m.route.from === "query") args = queryArgs(new URL(req.url).searchParams);
  else {
    try {
      const body: unknown = await req.json();
      if (!body || typeof body !== "object" || Array.isArray(body)) return json(400, { error: "bad_request", message: "The body must be a JSON object." });
      args = body as Record<string, unknown>;
    } catch {
      return json(400, { error: "bad_request", message: "The body is not valid JSON." });
    }
  }

  try {
    const out = await runRoute(m.route, m.shortId, args, { ...key, origin: originFromHeaders(req.headers) });
    return json(m.route.status ?? 200, out);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Tool errors are short codes ("not_found") or "<arg> is required".
    if (/^[a-z_]+$/.test(msg)) return json(errorStatus(msg), { error: msg });
    if (/^[a-z_]+ is required$/.test(msg)) return json(400, { error: "bad_request", message: msg });
    log.error("api v2 request failed", { scope: "crumb/api-v2", tool: m.route.tool, err });
    return json(500, { error: "internal_error" });
  }
}

type P = { params: Promise<{ path?: string[] }> };
export const GET = async (req: Request, props: P) => {
  const params = await props.params;
  return handle(req, params.path ?? []);
};
export const POST = async (req: Request, props: P) => {
  const params = await props.params;
  return handle(req, params.path ?? []);
};
export const PATCH = async (req: Request, props: P) => {
  const params = await props.params;
  return handle(req, params.path ?? []);
};
