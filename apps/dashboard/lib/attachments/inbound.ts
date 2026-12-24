import "server-only";
import { eq } from "drizzle-orm";
import { db, inboundCaptures, replies } from "@crumb/db";
import { checkRateLimitAsync } from "@/lib/rate-limit";
import { redactFor } from "@/lib/privacy/policy";
import { LIMITS } from "@/lib/validation";
import { log } from "@/lib/log";
import { contentTypeAllowed, MAX_BYTES, storeFile } from "./store";

// Files on an inbound email (app/api/v1/inbound). They come from outside, so
// they pass the same type, size, rate and health information checks as an
// upload. A file that can't be kept is named under the message, with why.

export type MailFile = { filename: string; contentType: string; bytes: Buffer };
export type MailFiles = { keep: MailFile[]; skipped: string[] };

// Signatures carry logos and tracking pixels as small inline images. A pasted
// screenshot is inline too, but larger.
const INLINE_ICON_BYTES = 5 * 1024;

// Mail clients often send application/octet-stream for a file they don't know.
const BY_EXTENSION: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", heic: "image/heic",
  pdf: "application/pdf", json: "application/json", zip: "application/zip",
  txt: "text/plain", log: "text/plain", csv: "text/csv", md: "text/markdown",
  doc: "application/msword", xls: "application/vnd.ms-excel",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

function field(o: Record<string, unknown>, ...names: string[]): string {
  for (const n of names) if (typeof o[n] === "string" && o[n]) return o[n] as string;
  return "";
}

/** Read `attachments` off a provider's payload: which files to keep, and which not. */
export function readMailFiles(raw: unknown): MailFiles {
  const out: MailFiles = { keep: [], skipped: [] };
  if (!Array.isArray(raw)) return out;
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const a = entry as Record<string, unknown>;
    // The base name on one line: it is shown under the message.
    const filename = field(a, "filename", "name", "Name").split(/[\\/]/).pop()!.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, 255) || "attachment";
    const declared = field(a, "content_type", "contentType", "ContentType", "type").split(";")[0]!.trim().toLowerCase().slice(0, 128);
    const contentType = !declared || declared === "application/octet-stream"
      ? BY_EXTENSION[filename.split(".").pop()!.toLowerCase()] ?? "application/octet-stream"
      : declared;
    const content = field(a, "content", "Content");
    const inline = !!field(a, "content_id", "contentId", "ContentID") || field(a, "disposition", "content_disposition").startsWith("inline");

    // Size first, off the base64 length, so an oversized file is never decoded.
    const tooBig = content.length * 0.75 > MAX_BYTES * 1.05;
    const bytes = tooBig ? null : Buffer.from(content, "base64");
    if (bytes && bytes.length > 0 && bytes.length < INLINE_ICON_BYTES && inline && contentType.startsWith("image/")) continue;
    const why = !contentTypeAllowed(contentType) ? "file type not supported"
      : !bytes || bytes.length > MAX_BYTES ? "over 10 MB"
      : bytes.length === 0 ? "arrived empty"
      : null;
    if (why) out.skipped.push(`${filename} (${why})`);
    else out.keep.push({ filename, contentType, bytes: bytes! });
  }
  return out;
}

/** Hold a sender to the upload route's own rate: files past it are skipped. */
export async function limitMailFiles(workspaceId: string, sender: string | null, files: MailFiles): Promise<MailFiles> {
  const out: MailFiles = { keep: [], skipped: [...files.skipped] };
  for (const f of files.keep) {
    const rl = await checkRateLimitAsync(`mail-files:${workspaceId}:${sender ?? ""}`, { capacity: 20, refillPerSec: 0.33 });
    if (rl.ok) out.keep.push(f);
    else out.skipped.push(`${f.filename} (too many files at once)`);
  }
  return out;
}

const NAMED = 10;

/** The message with a line naming the files that didn't make it, within the reply limit. */
export function withSkipped(body: string, skipped: string[]): string {
  if (!skipped.length) return body.slice(0, LIMITS.reply);
  const more = skipped.length > NAMED ? `, and ${skipped.length - NAMED} more` : "";
  const note = `Not attached: ${skipped.slice(0, NAMED).join(", ")}${more}`;
  return `${body.slice(0, LIMITS.reply - note.length - 2)}\n\n${note}`.trim();
}

type Ws = Parameters<typeof storeFile>[0];

// Stores the files and returns those that failed, for the caller to name.
async function keep(ws: Ws, files: MailFile[], owner: Parameters<typeof storeFile>[2]): Promise<string[]> {
  const failed: string[] = [];
  for (const f of files) {
    try {
      await storeFile(ws, { ...f, filename: redactFor(ws, f.filename) }, owner);
    } catch (err) {
      failed.push(`${redactFor(ws, f.filename)} (couldn't be saved)`);
      log.error("saving an emailed file failed", { scope: "crumb/inbound", workspaceId: ws.id, err });
    }
  }
  return failed;
}

/** Store an email's files on the capture it became. */
export async function keepCaptureFiles(ws: Ws, captureId: string, files: MailFile[]): Promise<void> {
  const failed = await keep(ws, files, { captureId });
  if (!failed.length) return;
  const [c] = await db.select({ body: inboundCaptures.body }).from(inboundCaptures).where(eq(inboundCaptures.id, captureId)).limit(1);
  if (c) await db.update(inboundCaptures).set({ body: withSkipped(c.body, failed) }).where(eq(inboundCaptures.id, captureId));
}

/** Store an email's files on the thread message it became. */
export async function keepReplyFiles(ws: Ws, reply: { id: string; body: string; accountUserId: string }, files: MailFile[]): Promise<void> {
  const failed = await keep(ws, files, { replyId: reply.id, uploadedByAccountUserId: reply.accountUserId });
  if (failed.length) await db.update(replies).set({ body: withSkipped(reply.body, failed) }).where(eq(replies.id, reply.id));
}
