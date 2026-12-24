import "server-only";
import { db, attachments, type Attachment, type Workspace } from "@crumb/db";
import { newStorageKey, putBytes } from "@/lib/storage";
import { phiOn } from "@/lib/privacy/phi-gate";
import { scanFile } from "@/lib/privacy/ocr";
import { keepFile } from "@/lib/privacy/vault";
import { seal } from "@/lib/crypto-at-rest";

// What Crumb accepts as an attachment and the one way it is stored, whether it
// came in as an upload (app/api/v1/uploads) or with an email (./inbound).

export const MAX_BYTES = 10 * 1024 * 1024; // 10MB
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

export function contentTypeAllowed(ct: string): boolean {
  const lower = ct.toLowerCase();
  return ALLOWED_PREFIXES.some(p => lower.startsWith(p));
}

type Owner = Partial<Pick<Attachment, "replyId" | "captureId" | "uploadedByWorkspaceUserId" | "uploadedByAccountUserId">>;

export async function storeFile(
  ws: Pick<Workspace, "id" | "enterprise" | "redactKinds" | "phiScanFiles">,
  file: { filename: string; contentType: string; bytes: Buffer },
  owner: Owner,
): Promise<{ row: Attachment; phi: "held" | "redacted" | null }> {
  const { contentType, bytes: original } = file;
  const filename = file.filename.slice(0, 255);
  const key = newStorageKey(filename);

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
    ...owner,
  }).returning();

  if (scan?.action === "redacted") await keepFile(ws.id, row!.id, "redacted", original, contentType, scan.kinds);
  if (held) await keepFile(ws.id, row!.id, "held", original, contentType, []);
  return { row: row!, phi: held ? "held" : scan?.action === "redacted" ? "redacted" : null };
}
