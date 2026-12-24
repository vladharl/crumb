import { NextResponse } from "next/server";
import { bearerFromRequest, resolveApiKey } from "@/lib/api-keys";
import { callerIpFromRequest, checkRateLimitAsync, tooManyRequests } from "@/lib/rate-limit";
import { recordAudit } from "@/lib/audit";
import { importAccountAttributes } from "@/lib/account-attributes-db";
import { isDemo } from "@/lib/demo";
import { can, may } from "@/lib/permissions";
import { keyPerms } from "@/lib/permissions-db";
import { hasScope } from "@/lib/api-scopes";
import { log } from "@/lib/log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/v1/accounts/attributes
// Bulk-set account ARR and custom-field values, for a nightly job from a CRM
// or a warehouse (BigQuery, Snowflake, dbt). Auth: an API key (Settings >
// API keys) whose creator is an admin or PM.
//
// Body: NDJSON (one object per line), a JSON array, or CSV with a header row.
// Each record names its account by `id`, `crm_id` or `name`; `arr` is in
// dollars; every other key is a custom field by label or id. An empty value
// clears a field; a key left out keeps its value.
//
// A key whose creator can't see ARR gets a 400 for a file that sets it.
//
// Query: ?dry_run=1 reports what would change without writing.
//        ?create=1 makes an account for a name that matches none.

const MAX_BYTES = 5 * 1024 * 1024;

export async function POST(req: Request) {
  const key = await resolveApiKey(bearerFromRequest(req));
  if (!key) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
  if (!may(key, "customers.edit") || !hasScope(key, "write")) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (isDemo({ slug: key.workspaceSlug })) return NextResponse.json({ error: "demo_read_only" }, { status: 403 });
  const perms = await keyPerms(key);
  if (!can(perms, "accounts.import")) return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const rl = await checkRateLimitAsync(`attrs:${key.apiKeyId}`, { capacity: 10, refillPerSec: 0.2 });
  if (!rl.ok) return tooManyRequests(rl.retryAfterSeconds);

  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MAX_BYTES) return NextResponse.json({ error: "too_large", max_bytes: MAX_BYTES }, { status: 413 });
  const text = await req.text();
  if (text.length > MAX_BYTES) return NextResponse.json({ error: "too_large", max_bytes: MAX_BYTES }, { status: 413 });

  const url = new URL(req.url);
  const flag = (k: string) => ["1", "true", "yes"].includes((url.searchParams.get(k) ?? "").toLowerCase());
  const dryRun = flag("dry_run");
  const r = await importAccountAttributes(key.workspaceId, text, { dryRun, create: flag("create"), hideArr: !can(perms, "arr.view") });
  if (r.error) return NextResponse.json({ error: "bad_input", message: r.error }, { status: 400 });
  if (!dryRun) {
    await recordAudit(key.workspaceId, {
      action: "accounts.imported", actor: { type: "api_key", id: key.apiKeyId, label: key.name },
      target: { type: "accounts" }, meta: { created: r.created, updated: r.updated, failed: r.failed, via: "api" },
      ip: callerIpFromRequest(req), userAgent: req.headers.get("user-agent"),
    });
    log.info("account attributes imported", {
      scope: "crumb/accounts", workspaceId: key.workspaceId, apiKeyId: key.apiKeyId,
      created: r.created, updated: r.updated, failed: r.failed,
    });
  }
  return NextResponse.json({
    dry_run: r.dryRun,
    created: r.created,
    updated: r.updated,
    unchanged: r.unchanged,
    failed: r.failed,
    ignored_keys: r.ignored,
    errors: r.errors,
    changes: r.changes.map((c) => ({ line: c.line, account: c.account, is_new: c.isNew, changes: c.changes })),
  });
}
