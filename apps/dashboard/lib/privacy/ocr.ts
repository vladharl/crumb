import "server-only";
import { createRequire } from "node:module";
import { PNG } from "pngjs";
import jpeg from "jpeg-js";
import { findPhi, redactPhi, type PhiKind } from "./phi";
import { log } from "@/lib/log";

// Health information in uploaded files (lib/privacy/phi). Runs on the upload
// route when the workspace has health information on and phi_scan_files set.
//
//   PNG, JPEG  OCR (tesseract.js, English, on this server) reads the words,
//              findPhi marks the PHI ones, and black boxes cover them. The
//              file stored is the covered one.
//   text, CSV, JSON  the text itself is redacted.
//   anything else (PDF, Office, GIF, WebP, HEIC…)  can't be read here, so the
//              file is held: stored sealed, and only a PHI reviewer opens it.
//
// No file leaves this server: the OCR engine and its English model ship in
// the image (@tesseract.js-data/eng), with no download at run time.
// ponytail: a face in a photo is not detected; nor is handwriting OCR can't read.

export type ScanResult =
  | { action: "clean"; bytes: Buffer }
  | { action: "redacted"; bytes: Buffer; count: number; kinds: PhiKind[] }
  | { action: "hold"; reason: "unreadable" | "too_large" };

const MAX_PIXELS = 25_000_000; // about 5000 x 5000
const OCR_TIMEOUT_MS = 30_000;
const PAD = 3;

type Word = { text: string; bbox: { x0: number; y0: number; x1: number; y1: number } };
type Raster = { width: number; height: number; data: Buffer | Uint8Array };

const req = createRequire(import.meta.url);

let workerPromise: Promise<{ recognize: (img: Buffer, o: object, out: object) => Promise<{ data: { blocks: unknown[] | null } }> }> | null = null;

// The package is external to the bundle (next.config), so its own __dirname
// gives the real folder in dev, in the standalone image and in tests.
function langPath(): string {
  return process.env.CRUMB_OCR_LANG_PATH || (req("@tesseract.js-data/eng") as { langPath: string }).langPath;
}

// One worker per process, made on first use (about half a second).
async function worker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { createWorker } = req("tesseract.js") as typeof import("tesseract.js");
      // errorHandler: without one a worker failure is thrown as an uncaught
      // exception; the upload then holds the file and the next scan retries.
      return createWorker("eng", 1, {
        langPath: langPath(), gzip: true, cacheMethod: "none",
        errorHandler: (e: unknown) => { workerPromise = null; log.warn("ocr worker failed", { scope: "crumb/phi", error: String(e) }); },
      }) as never;
    })();
    workerPromise.catch(() => { workerPromise = null; });
  }
  return workerPromise;
}

function words(blocks: unknown[] | null): Word[] {
  const out: Word[] = [];
  for (const b of (blocks ?? []) as { paragraphs: { lines: { words: Word[] }[] }[] }[]) {
    for (const p of b.paragraphs ?? []) for (const l of p.lines ?? []) for (const w of l.words ?? []) out.push(w);
  }
  return out;
}

/** Which OCR words fall inside a PHI span of the text they make, joined by spaces. */
export function phiWords(ws: { text: string }[]): { hit: boolean[]; kinds: PhiKind[] } {
  let text = "";
  const at: { start: number; end: number }[] = [];
  for (const w of ws) {
    const start = text.length;
    text += w.text;
    at.push({ start, end: text.length });
    text += " ";
  }
  const spans = findPhi(text);
  const kinds = new Set<PhiKind>();
  const hit = at.map(a => {
    const s = spans.find(sp => a.start < sp.end && a.end > sp.start);
    if (s) kinds.add(s.kind);
    return !!s;
  });
  return { hit, kinds: [...kinds] };
}

function cover(img: Raster, boxes: Word["bbox"][]) {
  const { width, height, data } = img;
  for (const b of boxes) {
    const x0 = Math.max(0, b.x0 - PAD), y0 = Math.max(0, b.y0 - PAD);
    const x1 = Math.min(width, b.x1 + PAD), y1 = Math.min(height, b.y1 + PAD);
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * width + x) * 4;
        data[i] = 0; data[i + 1] = 0; data[i + 2] = 0; data[i + 3] = 255;
      }
    }
  }
}

function decode(bytes: Buffer, type: string): Raster | null {
  try {
    if (type === "image/png") return PNG.sync.read(bytes);
    return jpeg.decode(bytes, { useTArray: true, maxMemoryUsageInMB: 512, maxResolutionInMP: MAX_PIXELS / 1e6 });
  } catch {
    return null;
  }
}

function encode(img: Raster, type: string): Buffer {
  if (type === "image/png") {
    const png = new PNG({ width: img.width, height: img.height });
    png.data = Buffer.from(img.data);
    return PNG.sync.write(png);
  }
  return Buffer.from(jpeg.encode({ width: img.width, height: img.height, data: img.data }, 90).data);
}

export function scannable(contentType: string): "image" | "text" | null {
  const t = contentType.toLowerCase().split(";")[0]!.trim();
  if (t === "image/png" || t === "image/jpeg" || t === "image/jpg") return "image";
  if (t.startsWith("text/") || t === "application/json") return "text";
  return null;
}

/** Scan one uploaded file for PHI. Never throws: a failure holds the file. */
export async function scanFile(bytes: Buffer, contentType: string): Promise<ScanResult> {
  const kind = scannable(contentType);
  if (!kind) return { action: "hold", reason: "unreadable" };
  try {
    if (kind === "text") {
      // Not UTF-8 text, whatever its type says (a renamed image, UTF-16).
      if (bytes.includes(0)) return { action: "hold", reason: "unreadable" };
      const r = redactPhi(bytes.toString("utf8"));
      return r.count ? { action: "redacted", bytes: Buffer.from(r.text, "utf8"), count: r.count, kinds: r.kinds } : { action: "clean", bytes };
    }
    const type = contentType.toLowerCase() === "image/png" ? "image/png" : "image/jpeg";
    const img = decode(bytes, type);
    if (!img) return { action: "hold", reason: "unreadable" };
    if (img.width * img.height > MAX_PIXELS) return { action: "hold", reason: "too_large" };
    // A stuck OCR worker must not hang the upload: hold the file instead.
    const r = await Promise.race([
      worker().then(w => w.recognize(bytes, {}, { blocks: true, text: false })),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("ocr_timeout")), OCR_TIMEOUT_MS)),
    ]);
    const ws = words(r.data.blocks).filter(x => x.text.trim());
    const { hit, kinds } = phiWords(ws);
    const boxes = ws.filter((_, i) => hit[i]).map(x => x.bbox);
    if (!boxes.length) return { action: "clean", bytes };
    cover(img, boxes);
    return { action: "redacted", bytes: encode(img, type), count: boxes.length, kinds };
  } catch {
    return { action: "hold", reason: "unreadable" };
  }
}
