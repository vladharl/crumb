// The page's last few errors, sent with a bug report so engineering sees what
// broke without asking for a recording: uncaught errors, console.error and
// failed requests. Messages are scrubbed (emails, long numbers, bearer tokens,
// secret-looking key=value pairs) and cut short. Off with
// data-capture-errors="false".
import { redactPairs, redactUrl } from "./redact";

export type PageError = { t: string; kind: "error" | "console" | "network"; msg: string };

const MAX = 10;
const LEN = 300;
const buf: PageError[] = [];

export function scrubMessage(s: string): string {
  return redactPairs(
    s.replace(/[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}/gi, "[email]")
      .replace(/\bbearer\s+[\w.~+/-]+=*/gi, "Bearer [redacted]")
      .replace(/\d{8,}/g, "[number]"),
  ).replace(/\s+/g, " ").trim().slice(0, LEN);
}

export function pushError(kind: PageError["kind"], msg: string, now = new Date()): void {
  const m = scrubMessage(msg);
  if (!m) return;
  buf.push({ t: now.toISOString(), kind, msg: m });
  if (buf.length > MAX) buf.splice(0, buf.length - MAX);
}

export function recentErrors(): PageError[] {
  return buf.slice();
}

function text(v: unknown): string {
  if (v instanceof Error) return `${v.name}: ${v.message}`;
  if (typeof v === "string") return v;
  try { return JSON.stringify(v) ?? String(v); } catch { return String(v); }
}

// Requests to `ignorePrefix` (the widget's own API) are left out.
export function captureErrors(ignorePrefix: string): void {
  window.addEventListener("error", e => pushError("error", e.error ? text(e.error) : e.message));
  window.addEventListener("unhandledrejection", e => pushError("error", `Unhandled rejection: ${text(e.reason)}`));
  const orig = console.error;
  console.error = (...args: unknown[]) => {
    try { pushError("console", args.map(text).join(" ")); } catch { /* never break the host's logging */ }
    orig.apply(console, args);
  };
  const f = window.fetch;
  if (typeof f !== "function") return;
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const where = (() => { try { const u = new URL(url, location.href); return redactUrl(u.origin + u.pathname); } catch { return ""; } })();
    const mine = url.startsWith(ignorePrefix);
    try {
      const res = await f(input, init);
      if (!mine && res.status >= 400) pushError("network", `${method} ${where} → ${res.status}`);
      return res;
    } catch (err) {
      if (!mine) pushError("network", `${method} ${where} failed: ${text(err)}`);
      throw err;
    }
  };
}
