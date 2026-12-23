import { z } from "zod";
import type { PageLog } from "@crumb/db";
import { isSecretKey, redactPairs } from "./secret-names";

// The page's logs that come with a request from the widget: console calls,
// network requests and uncaught errors. The widget scrubs and caps them
// (apps/widget/src/logs.ts); the server does both again, since the body is
// only a request anyone can post. A bad line is dropped, never the feedback.
const MAX_LINES = 500;
const MAX_MSG = 1000;
const MAX_CHARS = 120_000;

// Same rules as the widget's scrub; a unit test holds the two together.
const TEXT_PAIR = /("?)([\w-]{2,40})\1(\s*[:=]\s*)(\[redacted\]|"(?:[^"\\]|\\.)*"|'[^']*'|[^\s,;&})\]]+)/g;
export function scrubLog(s: string): string {
  return s
    .replace(/[^\s@<>"']{1,64}@[^\s@<>"']{1,200}\.[a-z]{2,}/gi, "[email]")
    .replace(/\b(bearer|basic)\s+[\w.~+/-]{6,}=*/gi, "$1 [redacted]")
    .replace(/\beyJ[\w-]{8,}\.[\w-]+(?:\.[\w-]*)?/g, "[token]")
    .replace(/\b(?:sk|pk|rk|gh[pousr]|xox[abeprs])[-_][\w-]{10,}/g, "[key]")
    .replace(/\S+/g, redactPairs)
    .replace(TEXT_PAIR, (m, q: string, k: string, sep: string) =>
      (isSecretKey(k) && !/code$|^key$/i.test(k) ? `${q}${k}${q}${sep}[redacted]` : m))
    .replace(/\b\d(?:[ -]?\d){12,18}\b|\d{8,}/g, "[number]")
    .trim()
    .slice(0, MAX_MSG);
}

const line = z.object({
  t: z.string().datetime(),
  kind: z.enum(["error", "console", "network"]),
  msg: z.string().transform(s => scrubLog(s.slice(0, MAX_MSG * 2))).pipe(z.string().min(1)),
  level: z.enum(["log", "info", "warn", "error", "debug"]).optional().catch(undefined),
  status: z.number().int().min(0).max(999).optional().catch(undefined),
  ms: z.number().min(0).max(86_400_000).transform(Math.round).optional().catch(undefined),
  n: z.number().int().min(2).max(1_000_000).optional().catch(undefined),
}).strip();

export const pageLogsSchema = z.array(z.unknown())
  .transform((list): PageLog[] => {
    const out: PageLog[] = [];
    let room = MAX_CHARS;
    for (const raw of list.slice(-MAX_LINES)) {
      const r = line.safeParse(raw);
      if (!r.success) continue;
      room -= r.data.msg.length;
      if (room < 0) break;
      out.push(r.data);
    }
    return out;
  })
  .optional()
  .catch(undefined);
