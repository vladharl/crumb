import { isDemo } from "@/lib/demo";
import { NextResponse } from "next/server";
import { db, attachments } from "@crumb/db";
import { cors, fail, preflight, resolveCustomer } from "@/lib/public-api";
import { getSession } from "@/lib/auth";
import { newStorageKey, putBytes } from "@/lib/storage";
import type { Workspace } from "@crumb/db";
import { phiOn } from "@/lib/privacy/phi-gate";
import { scanFile } from "@/lib/privacy/ocr";
import { keepFile } from "@/lib/privacy/vault";
import { seal } from "@/lib/crypto-at-rest";
import { callerIpFromRequest, checkRateLimitAsync, tooManyRequests } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function OPTIONS() {
  return preflight();
}

const MAX_BYTES = 10 * 1024 * 1024; // 10MB
const ALLOWED_PREFIXES = [
  "image/",
  // Voice notes from the mobile SDKs (m4a, aac, mp3, ogg, webm, wav).
  "audio/",
  "application/pdf",
  "application/json",
  "application/zip",
  "application/vnd.openxmlformats-officedocument.",
  "application/msword",
  "application/vnd.ms-excel",
  "text/",
];

function contentTypeAllowed(ct: string): boolean {
  const lower = ct.toLowerCase();
  return ALLOWED_PREFIXES.some(p => lower.startsWith(p));
}

// ─── POST /api/v1/uploads ──────────────────────────────────────
// Multipart upload (single `file` field). Auth: vendor session OR
// customer JWT/email fallback. Returns the new attachment row so the
// client can include its id in the next reply submission.
export async function POST(req: Request) {
  // Tighter limit for uploads — files cost storage + bandwidth.
  const rl = await checkRateLimitAsync(`uploads:${callerIpFromRequest(req)}`, { capacity: 20, refillPerSec: 0.33 });
  if (!rl.ok) return tooManyRequests(rl.retryAfterSeconds);

  // Parse the multipart body exactly once. Reading the request body twice
  // (a clone() peek for the customer fields, then again here) could drop the
  // upstream connection mid-upload and surface as a 502 from the proxy, so we
  // parse up front and reuse the parsed form for both auth and the file.
  const form = await req.formData().catch(() => null);
  if (!form) return fail(400, "bad_multipart");

  // Vendor side first — preferred when a dashboard cookie is present.
  const session = await getSession();
  if (session && isDemo(session.workspace)) return NextResponse.json({ error: "demo_read_only" }, { status: 403 });
  let uploaderWorkspaceUserId: string | null = null;
  let uploaderAccountUserId: string | null = null;
  let ws: Workspace;

  if (session) {
    uploaderWorkspaceUserId = session.user.id;
    ws = session.workspace;
  } else {
    // Customer side. resolveCustomer reads the JWT from the request headers;
    // the workspace_slug + email come from the already-parsed form for the
    // legacy trusted-email path.
    const r = await resolveCustomer(req, {
      workspaceSlug: form.get("workspace_slug")?.toString() ?? null,
      email: form.get("account_user_email")?.toString() ?? null,
      accountName: form.get("account_name")?.toString() ?? null,
      userName: form.get("account_user_name")?.toString() ?? null,
    });
    if (!r.ok) return fail(r.status, r.error);
    uploaderAccountUserId = r.ctx.user.id;
    ws = r.ctx.workspace;
  }

  const file = form.get("file");
  if (!(file instanceof File)) return fail(400, "missing_file");
  if (file.size <= 0) return fail(400, "empty_file");
  if (file.size > MAX_BYTES) return fail(413, "file_too_large");

  const contentType = file.type || "application/octet-stream";
  if (!contentTypeAllowed(contentType)) return fail(415, "unsupported_type");

  const filename = (file.name || "upload").slice(0, 255);
  const key = newStorageKey(filename);
  const original = Buffer.from(await file.arrayBuffer());

  // Health information on: OCR covers PHI in screenshots, text files are
  // redacted, and files it can't read are held for a reviewer (stored
  // sealed, opened only from the vault). lib/privacy/ocr.
  const scan = phiOn(ws) && ws.phiScanFiles ? await scanFile(original, contentType) : null;
  const held = scan?.action === "hold";
  const bytes = scan?.action === "redacted" ? scan.bytes : original;
  await putBytes({ key, bytes: held ? Buffer.from(seal(original.toString("base64")), "utf8") : bytes, contentType });

  const [row] = await db.insert(attachments).values({
    filename,
    contentType,
    sizeBytes: bytes.length,
    storageKey: key,
    uploadedByWorkspaceUserId: uploaderWorkspaceUserId,
    uploadedByAccountUserId: uploaderAccountUserId,
  }).returning();

  if (scan?.action === "redacted") await keepFile(ws.id, row!.id, "redacted", original, contentType, scan.kinds);
  if (held) await keepFile(ws.id, row!.id, "held", original, contentType, []);

  return cors(NextResponse.json({
    id: row!.id,
    filename: row!.filename,
    content_type: row!.contentType,
    size_bytes: row!.sizeBytes,
    // "redacted": PHI was covered; "held": a reviewer must open it.
    ...(scan && scan.action !== "clean" ? { phi: scan.action === "hold" ? "held" : "redacted" } : {}),
  }, { status: 201 }));
}
