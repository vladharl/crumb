// What one network request becomes on a recording: address, status, timing
// and, unless the site turns contents off, headers, payload and response.
// The recorder (widget-record.ts) reads the request, and this file decides
// what stays. The server cleans every event again (apps/dashboard/lib/replay/
// net.ts, which a unit test holds this to).
//
// Out: values with a secret-looking name (Authorization, Cookie, password,
// token), emails, card and social security
// numbers, and text shaped like a token or an API key.
// ponytail: names, addresses and a secret under an innocent name still record.
import { isSecretKey, redactPairs, redactUrl } from "./redact";

export type NetHeader = [name: string, value: string];

export type NetEvent = {
  /** When it was sent, in epoch ms. The event itself lands when it ends. */
  at?: number;
  method: string;
  url: string;
  status: number;
  durationMs: number;
  reqHeaders?: NetHeader[];
  respHeaders?: NetHeader[];
  reqBody?: string;
  respBody?: string;
  reqBytes?: number;
  respBytes?: number;
  error?: string;
};

// What the recorder saw, before the policy is applied.
export type RawNet = {
  at?: number;
  method: string;
  url: string;
  status: number;
  durationMs: number;
  error?: string;
  reqHeaders?: NetHeader[];
  respHeaders?: NetHeader[];
  reqBody?: unknown;  // whatever was handed to fetch / XHR.send
  respText?: string;  // only read when contents are on
  respNote?: string;  // why there is no text: "[image/png]"
};

export const MAX_BODY = 10_000;
// Over this a body isn't parsed, so a secret in it could slip by: it stays out.
export const MAX_READ = 500_000;
const MAX_HEADERS = 50;
const MAX_HEADER = 500;

const clip = (s: string, max = MAX_BODY): string => (s.length > max ? s.slice(0, max) + "…[truncated]" : s);

function isCard(s: string): boolean {
  const d = s.replace(/\D/g, "");
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    const n = Number(d[d.length - 1 - i]) * (i % 2 ? 2 : 1);
    sum += n > 9 ? n - 9 : n;
  }
  return sum % 10 === 0;
}

// Personal or secret by its shape, whatever it's called. Ids and timestamps
// stay: engineering needs them.
export function scrubShapes(s: string): string {
  return s
    .replace(/[^\s@<>"'=&:,]{1,64}(?:@|%40)[^\s@<>"'&,]{1,200}\.[a-z]{2,}/gi, "[email]")
    .replace(/\b(bearer|basic)\s+[\w.~+/-]{6,}=*/gi, "$1 [redacted]")
    .replace(/\beyJ[\w-]{8,}\.[\w-]+(?:\.[\w-]*)?/g, "[token]")
    .replace(/\b(?:sk|pk|rk|gh[pousr]|xox[abeprs])[-_][\w-]{10,}/g, "[key]")
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, "[ssn]")
    .replace(/\b\d(?:[ -]?\d){13,18}\b/g, m => (isCard(m) ? "[card]" : m));
}

// Parsed JSON: secret-keyed values go, strings get the pair pass (a presigned
// URL inside a response, say).
function scrub(v: unknown, key = ""): unknown {
  if (isSecretKey(key) && v !== null) return "[redacted]";
  if (typeof v === "string") return redactPairs(v);
  if (Array.isArray(v)) return v.map(x => scrub(x));
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v)) out[k] = scrub((v as Record<string, unknown>)[k], k);
    return out;
  }
  return v;
}

// "key": value pairs in text that isn't one JSON document (NDJSON, JSONP), and
// <key>value</key> in XML.
const JSON_PAIR = /("([^"\\]*)"\s*:\s*)("(?:[^"\\]|\\.)*"|[^\s,}\]]+)/g;
const XML_PAIR = /(<([\w:.-]+)(?:\s[^<>]*)?>)([^<]+)(?=<\/)/g;

export function redactBody(s: string): string {
  try { return scrubShapes(JSON.stringify(scrub(JSON.parse(s)))); } catch { /* not a JSON document */ }
  return scrubShapes(redactPairs(s
    .replace(JSON_PAIR, (m, head: string, k: string) => (isSecretKey(k) ? `${head}"[redacted]"` : m))
    .replace(XML_PAIR, (m, tag: string, k: string) => (isSecretKey(k) ? `${tag}[redacted]` : m))));
}

export function redactHeaders(list: NetHeader[]): NetHeader[] {
  return list.slice(0, MAX_HEADERS).map(([k, v]) => [
    clip(k, 100),
    isSecretKey(k) ? "[redacted]" : clip(scrubShapes(redactPairs(v)), MAX_HEADER),
  ]);
}

const bodyText = (s: string): string => (s.length > MAX_READ ? `[too large: ${Math.round(s.length / 1000)} KB]` : clip(redactBody(s)));

function bodyToText(body: unknown): { text?: string; bytes?: number } {
  if (body == null || body === "") return {};
  if (typeof body === "string" || body instanceof URLSearchParams) {
    const s = String(body);
    return { text: bodyText(s), bytes: s.length };
  }
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    const out: string[] = [];
    body.forEach((v, k) => { out.push(`${k}=${isSecretKey(k) ? "[redacted]" : typeof v === "string" ? v : `[file, ${v.size} bytes]`}`); });
    return { text: clip(scrubShapes(out.join("\n"))) };
  }
  const name = (body as { constructor?: { name?: string } })?.constructor?.name;
  return { text: `[${name ?? "binary"}]` };
}

// What one captured request becomes on the recording.
export function toNetEvent(r: RawNet, withContents: boolean): NetEvent {
  const ev: NetEvent = { method: r.method, url: scrubShapes(redactUrl(r.url)), status: r.status, durationMs: r.durationMs };
  if (r.at) ev.at = r.at;
  if (r.error) ev.error = r.error;
  if (!withContents) return ev;
  if (r.reqHeaders?.length) ev.reqHeaders = redactHeaders(r.reqHeaders);
  if (r.respHeaders?.length) ev.respHeaders = redactHeaders(r.respHeaders);
  const req = bodyToText(r.reqBody);
  if (req.text !== undefined) { ev.reqBody = req.text; if (req.bytes !== undefined) ev.reqBytes = req.bytes; }
  if (r.respText) { ev.respBody = bodyText(r.respText); ev.respBytes = r.respText.length; }
  else if (r.respNote) ev.respBody = r.respNote;
  return ev;
}
