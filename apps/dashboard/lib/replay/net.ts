import { isSecretKey, redactPairs } from "@/lib/secret-names";
import { redactText } from "@/lib/privacy/redact";

// The page's network requests on a recording: rrweb custom events (type 5,
// tag "network"). The widget redacts and caps them (apps/widget/src/net.ts).
// The server does both again before it stores a chunk, since anyone can post
// one and an older widget may know fewer secrets, then applies the workspace's
// own redaction rules. A unit test holds the two files together.

const MAX_BODY = 10_020; // the widget's 10,000 and its "…[truncated]"
const MAX_READ = 500_000;
const MAX_HEADERS = 50;
const MAX_HEADER = 520;

function isCard(s: string): boolean {
  const d = s.replace(/\D/g, "");
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    const n = Number(d[d.length - 1 - i]) * (i % 2 ? 2 : 1);
    sum += n > 9 ? n - 9 : n;
  }
  return sum % 10 === 0;
}

export function scrubShapes(s: string): string {
  return s
    .replace(/[^\s@<>"'=&:,]{1,64}(?:@|%40)[^\s@<>"'&,]{1,200}\.[a-z]{2,}/gi, "[email]")
    .replace(/\b(bearer|basic)\s+[\w.~+/-]{6,}=*/gi, "$1 [redacted]")
    .replace(/\beyJ[\w-]{8,}\.[\w-]+(?:\.[\w-]*)?/g, "[token]")
    .replace(/\b(?:sk|pk|rk|gh[pousr]|xox[abeprs])[-_][\w-]{10,}/g, "[key]")
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, "[ssn]")
    .replace(/\b\d(?:[ -]?\d){13,18}\b/g, m => (isCard(m) ? "[card]" : m));
}

function scrub(v: unknown, key = ""): unknown {
  if (isSecretKey(key) && v !== null) return "[redacted]";
  if (typeof v === "string") return redactPairs(v);
  if (Array.isArray(v)) return v.map(x => scrub(x));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrub(x, k)]));
  return v;
}

const JSON_PAIR = /("([^"\\]*)"\s*:\s*)("(?:[^"\\]|\\.)*"|[^\s,}\]]+)/g;
const XML_PAIR = /(<([\w:.-]+)(?:\s[^<>]*)?>)([^<]+)(?=<\/)/g;

export function redactBody(s: string): string {
  try { return scrubShapes(JSON.stringify(scrub(JSON.parse(s)))); } catch { /* not a JSON document */ }
  return scrubShapes(redactPairs(s
    .replace(JSON_PAIR, (m, head: string, k: string) => (isSecretKey(k) ? `${head}"[redacted]"` : m))
    .replace(XML_PAIR, (m, tag: string, k: string) => (isSecretKey(k) ? `${tag}[redacted]` : m))));
}

export function redactUrl(url: string): string {
  return scrubShapes(redactPairs(url.replace(/^([a-z][a-z\d+.-]*:\/\/)[^/?#@]*@/i, "$1")));
}

export type NetHeader = [name: string, value: string];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

export function cleanNetEvents(events: unknown[], redactKinds?: readonly string[] | null): unknown[] {
  const own = (s: string): string => redactText(s, redactKinds).text;
  const body = (v: unknown): string | undefined =>
    (typeof v !== "string" || !v ? undefined : v.length > MAX_READ ? "[too large]" : own(redactBody(v)).slice(0, MAX_BODY));
  const headers = (v: unknown): NetHeader[] | undefined => {
    if (!Array.isArray(v)) return undefined;
    const out = v.slice(0, MAX_HEADERS).flatMap((h): NetHeader[] => {
      if (!Array.isArray(h) || typeof h[0] !== "string" || typeof h[1] !== "string") return [];
      const name = h[0].slice(0, 110);
      return [[name, isSecretKey(name) ? "[redacted]" : own(scrubShapes(redactPairs(h[1].slice(0, 10_000)))).slice(0, MAX_HEADER)]];
    });
    return out.length ? out : undefined;
  };
  const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);

  return events.map(e => {
    if (!isObj(e) || e.type !== 5 || !isObj(e.data) || e.data.tag !== "network") return e;
    const p = isObj(e.data.payload) ? e.data.payload : {};
    const payload = {
      at: num(p.at),
      method: String(p.method ?? "GET").slice(0, 20),
      url: own(redactUrl(String(p.url ?? "").slice(0, 8_000))),
      status: num(p.status) ?? 0,
      durationMs: num(p.durationMs) ?? 0,
      reqHeaders: headers(p.reqHeaders),
      respHeaders: headers(p.respHeaders),
      reqBody: body(p.reqBody),
      respBody: body(p.respBody),
      reqBytes: num(p.reqBytes),
      respBytes: num(p.respBytes),
      error: typeof p.error === "string" ? own(scrubShapes(p.error.slice(0, 1_000))) : undefined,
    };
    return { ...e, data: { ...e.data, payload } };
  });
}
