import { may } from "@/lib/permissions";
import { NextResponse } from "next/server";
import { bearerFromRequest, resolveApiKey } from "@/lib/api-keys";
import { checkRateLimitAsync, tooManyRequests } from "@/lib/rate-limit";
import { isDemo } from "@/lib/demo";
import { hasScope } from "@/lib/api-scopes";
import { importSignals } from "@/lib/signals/upload";
import { MAX_UPLOAD } from "@/lib/signals/parse";
import { log } from "@/lib/log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/v1/signals
// Bulk-load feedback for analytics: survey answers, a Play Console review
// export, support tags, anything with text. Auth: an API key with write scope
// whose creator is not a viewer.
//
// Body: NDJSON, a JSON array or CSV with a header row, up to 10,000 records.
// Each record needs `text` (or `body`). Optional: `id` (re-sending the same id
// updates it), `date`, `title`, `rating` (1-5), `channel` (beta|production),
// `lang`, `author`, `url`, `platform`, `app_version`, `os_version`, `device`,
// `country`, `account` (an account name). Other keys are kept as metadata.
// Without an id, the text and date name the record, so a repeat adds nothing.

const MAX_BYTES = 20 * 1024 * 1024;

export async function POST(req: Request) {
  const key = await resolveApiKey(bearerFromRequest(req));
  if (!key) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
  if (!may(key, "requests.edit") || !hasScope(key, "write")) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (isDemo({ slug: key.workspaceSlug })) return NextResponse.json({ error: "demo_read_only" }, { status: 403 });

  const rl = await checkRateLimitAsync(`signals:${key.apiKeyId}`, { capacity: 20, refillPerSec: 1 });
  if (!rl.ok) return tooManyRequests(rl.retryAfterSeconds);

  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MAX_BYTES) return NextResponse.json({ error: "too_large", max_bytes: MAX_BYTES }, { status: 413 });
  const text = await req.text();
  if (text.length > MAX_BYTES) return NextResponse.json({ error: "too_large", max_bytes: MAX_BYTES }, { status: 413 });

  const r = await importSignals(key.workspaceId, text);
  if (!r.ok) return NextResponse.json({ error: "bad_input", message: r.error, max_records: MAX_UPLOAD }, { status: 400 });
  log.info("signals uploaded", { scope: "crumb/signals", workspaceId: key.workspaceId, apiKeyId: key.apiKeyId, written: r.written, skipped: r.skipped });
  return NextResponse.json({ written: r.written, skipped: r.skipped });
}
