// What the page logged before the customer wrote in, sent with every request
// so engineering sees it without asking: console calls, network requests and
// uncaught errors. It stays in this tab's memory until they send. Values that
// look secret or personal come out here, and again on the server
// (apps/dashboard/lib/page-logs.ts, which a unit test holds this to). Request
// and response bodies, headers and cookies are never read. Off with
// data-capture-logs="false".
import { isSecretKey, redactPairs, redactUrl } from "./redact";

export type PageLog = {
  t: string;
  kind: "error" | "console" | "network";
  msg: string;
  /** Console calls: log, info, warn, error or debug. */
  level?: string;
  /** Requests: HTTP status (0 = no answer) and how long it took. */
  status?: number;
  ms?: number;
  /** The same line this many times in a row. */
  n?: number;
};

const MAX_LINES = 250; // of each: console and errors, network
const MAX_MSG = 1000;
const MAX_CHARS = 100_000; // of everything one request sends

const lines: PageLog[] = [];
const requests: PageLog[] = [];

// key: value and key = value in running text. Not for "code" and "key": an
// "exit code: 1" is what engineering is looking for.
const TEXT_PAIR = /("?)([\w-]{2,40})\1(\s*[:=]\s*)(\[redacted\]|"(?:[^"\\]|\\.)*"|'[^']*'|[^\s,;&})\]]+)/g;

export function scrub(s: string): string {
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

function add(ring: PageLog[], entry: PageLog): void {
  const last = ring[ring.length - 1];
  if (last && last.msg === entry.msg && last.level === entry.level && last.status === entry.status && last.kind === entry.kind) {
    last.n = (last.n ?? 1) + 1;
    return;
  }
  ring.push(entry);
  if (ring.length > MAX_LINES) ring.shift();
}

export function pushLine(kind: "error" | "console", raw: string, level?: string, now = Date.now()): void {
  const msg = raw.slice(0, MAX_MSG * 2).trim();
  if (msg) add(lines, { t: new Date(now).toISOString(), kind, msg, ...(level ? { level } : {}) });
}

export function pushRequest(method: string, url: string, status: number | undefined, ms: number, at = Date.now(), note = ""): void {
  const msg = `${method} ${redactUrl(url)}${note}`.slice(0, MAX_MSG * 2).trim();
  add(requests, { t: new Date(at).toISOString(), kind: "network", msg, ...(status === undefined ? {} : { status }), ms: Math.round(ms) });
}

const bad = (l: PageLog): boolean => l.kind === "error" || l.level === "error" || (l.status !== undefined && (l.status === 0 || l.status >= 400));

// Scrubbed here, not as they come in: a page that logs a lot stays fast.
// Newest first until the size cap, errors ahead of the rest; oldest first out.
export function recentLogs(): PageLog[] {
  const all = [...lines, ...requests].sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  const newest = all.slice().reverse();
  let room = MAX_CHARS;
  const keep = new Set<PageLog>();
  for (const l of [...newest.filter(bad), ...newest.filter(x => !bad(x))]) {
    room -= Math.min(l.msg.length, MAX_MSG) + 80;
    if (room < 0) break;
    keep.add(l);
  }
  return all.filter(l => keep.has(l)).map(l => ({ ...l, msg: scrub(l.msg) }));
}

// One console argument as text: a few levels deep and a bounded number of
// values, so a page that logs its whole store doesn't slow down.
function show(v: unknown, left: { n: number }, depth = 0): string {
  if (typeof v === "string") return depth ? JSON.stringify(v.slice(0, 300)) : v;
  if (v === null || typeof v !== "object") return typeof v === "function" ? "[function]" : String(v);
  if (v instanceof Error) return errorText(v);
  if (v instanceof Element) return `<${v.tagName.toLowerCase()}${v.id ? `#${v.id}` : ""}>`;
  if (v instanceof Date) return isNaN(+v) ? "Invalid Date" : v.toISOString();
  if (v instanceof Response) return `[Response ${v.status} ${redactUrl(v.url)}]`;
  const name = v.constructor?.name ?? "Object";
  if (v === window || v instanceof Node || v instanceof Event || v instanceof Map || v instanceof Set || depth > 3 || left.n <= 0) return `[${name}]`;
  const out: string[] = [];
  const list = Array.isArray(v);
  for (const k of Object.keys(v)) {
    if (left.n-- <= 0 || out.length >= 40) { out.push("…"); break; }
    if (list) out.push(show((v as unknown[])[Number(k)], left, depth + 1));
    else out.push(`${JSON.stringify(k)}: ${isSecretKey(k) ? "[redacted]" : show((v as Record<string, unknown>)[k], left, depth + 1)}`);
  }
  return list ? `[${out.join(", ")}]` : `{${out.join(", ")}}`;
}

// Name, message and the first lines of the stack.
function errorText(e: Error): string {
  const head = `${e.name}: ${e.message}`;
  const stack = (e.stack ?? "").split("\n").map(l => l.trim()).filter(l => l && !head.startsWith(l) && /^at |@/.test(l)).slice(0, 6);
  return [head, ...stack].join("\n");
}

// console's own %s, %o and %c (styling, dropped), then the arguments.
export function consoleText(args: unknown[]): string {
  const left = { n: 200 };
  const rest = args.slice();
  let head = "";
  if (typeof rest[0] === "string" && /%[sdifoOc]/.test(rest[0])) {
    head = (rest.shift() as string).replace(/%([sdifoOc%])/g, (m, f: string) => {
      if (f === "%") return "%";
      if (!rest.length) return m;
      const v = rest.shift();
      return f === "c" ? "" : show(v, left);
    });
  }
  return [head, ...rest.map(v => show(v, left))].filter(Boolean).join(" ");
}

// Another customer signed in on this tab: what came before isn't theirs.
export function clearLogs(): void {
  lines.length = requests.length = 0;
}

// Requests under `ownPrefix` (Crumb's own) are left out.
export function captureLogs(ownPrefix: string): void {
  const begun = performance.now();
  const absolute = (u: string): string => { try { return new URL(u, location.href).href; } catch { return u; } };
  const skip = (u: string): boolean => u.startsWith(ownPrefix) || !/^https?:/i.test(u);

  window.addEventListener("error", e => {
    try { pushLine("error", e.error instanceof Error ? errorText(e.error) : e.message || "Script error"); } catch { /* ignore */ }
  });
  window.addEventListener("unhandledrejection", e => {
    try { pushLine("error", `Unhandled rejection: ${show(e.reason, { n: 200 })}`); } catch { /* ignore */ }
  });

  let busy = false; // a getter or toString that logs would come back here
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    const orig = console[level];
    if (typeof orig !== "function") continue;
    console[level] = (...args: unknown[]) => {
      if (!busy) {
        busy = true;
        try { pushLine("console", consoleText(args), level); } catch { /* never break the host's logging */ }
        busy = false;
      }
      orig.apply(console, args);
    };
  }

  const f = window.fetch;
  if (typeof f === "function") {
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const at = Date.now();
      let url = "", method = "GET";
      try {
        url = absolute(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
        method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      } catch { /* fetch itself reports a bad argument */ }
      try {
        const res = await f(input, init);
        if (!skip(url)) pushRequest(method, url, res.status, Date.now() - at, at);
        return res;
      } catch (err) {
        if (!skip(url)) pushRequest(method, url, 0, Date.now() - at, at, ` ${err instanceof Error ? err.message : ""}`);
        throw err;
      }
    };
  }

  const sent = new WeakMap<XMLHttpRequest, { method: string; url: string }>();
  const open = XMLHttpRequest.prototype.open as (...a: unknown[]) => void;
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...a: unknown[]) {
    sent.set(this, { method: String(a[0]).toUpperCase(), url: absolute(String(a[1])) });
    return open.apply(this, a);
  } as typeof XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body) {
    const r = sent.get(this);
    if (r && !skip(r.url)) {
      const at = Date.now();
      this.addEventListener("loadend", () => pushRequest(r.method, r.url, this.status, Date.now() - at, at), { once: true });
    }
    return send.call(this, body);
  };

  // Scripts, styles, images and fonts, and whatever loaded before the widget.
  try {
    new PerformanceObserver(list => {
      for (const e of list.getEntries() as PerformanceResourceTiming[]) {
        const api = e.initiatorType === "fetch" || e.initiatorType === "xmlhttprequest";
        if (skip(e.name) || (api && e.startTime >= begun)) continue; // seen above
        // 0 is a browser holding the status back (another origin), not a failure.
        const status = (e as PerformanceResourceTiming & { responseStatus?: number }).responseStatus || undefined;
        pushRequest(api ? "FETCH" : e.initiatorType.toUpperCase(), e.name, status, e.duration, performance.timeOrigin + e.startTime);
      }
    }).observe({ type: "resource", buffered: true });
  } catch { /* an old browser: only fetch and XHR */ }
}
