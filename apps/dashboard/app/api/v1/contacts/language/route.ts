import { may } from "@/lib/permissions";
import { NextResponse } from "next/server";
import { bearerFromRequest, resolveApiKey } from "@/lib/api-keys";
import { checkRateLimitAsync, tooManyRequests } from "@/lib/rate-limit";
import { setContactLangs } from "@/lib/contact-locale";
import { isDemo } from "@/lib/demo";
import { hasScope } from "@/lib/api-scopes";
import { CUSTOMER_LANGS } from "@/lib/email/customer-i18n";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/v1/contacts/language
// Sets the language customer emails go out in, per contact, for a nightly job
// from a CRM or warehouse. Auth: an API key with write scope whose creator is
// an admin or PM.
//
// Body: a JSON array (or {"contacts": [...]}) of {"email", "language"}, up to
// 10,000 rows. language: en, es, fr, de, pt, a locale like fr-CA, or a name
// like "Spanish"; empty clears it. Unknown emails are counted, never created.

const MAX_ROWS = 10_000;

export async function POST(req: Request) {
  const key = await resolveApiKey(bearerFromRequest(req));
  if (!key) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
  if (!may(key, "customers.edit") || !hasScope(key, "write")) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (isDemo({ slug: key.workspaceSlug })) return NextResponse.json({ error: "demo_read_only" }, { status: 403 });

  const rl = await checkRateLimitAsync(`contact-lang:${key.apiKeyId}`, { capacity: 10, refillPerSec: 0.2 });
  if (!rl.ok) return tooManyRequests(rl.retryAfterSeconds);

  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "bad_input", message: "Send JSON." }, { status: 400 }); }
  const rows = Array.isArray(body) ? body : (body as { contacts?: unknown })?.contacts;
  if (!Array.isArray(rows)) return NextResponse.json({ error: "bad_input", message: "Send an array of {email, language}." }, { status: 400 });
  if (rows.length > MAX_ROWS) return NextResponse.json({ error: "too_many", max_rows: MAX_ROWS }, { status: 413 });
  const r = await setContactLangs(key.workspaceId, rows.map(x => ({ email: (x as { email?: unknown })?.email, language: (x as { language?: unknown })?.language })));
  return NextResponse.json({ ...r, languages: CUSTOMER_LANGS });
}
