import { afterEach, describe, expect, it, vi } from "vitest";

// The page's logs on a request: read and scrubbed in the widget, scrubbed and
// capped again on the server.
for (const name of ["Element", "Node", "Event", "Response"]) vi.stubGlobal(name, (globalThis as Record<string, unknown>)[name] ?? class {});
vi.stubGlobal("window", globalThis);
const { clearLogs, consoleText, pushLine, pushRequest, recentLogs, scrub } = await import("../../../widget/src/logs");
const { pageLogsSchema, scrubLog } = await import("@/lib/page-logs");
const { isLogError } = await import("@/lib/page-log-kind");

afterEach(() => clearLogs());

const SECRETS: Array<[string, string]> = [
  ["TypeError for ana@acme.com card 4111111111111111 Bearer abc.def-123", "TypeError for [email] card [number] Bearer [redacted]"],
  ["card 4111 1111 1111 1111 declined", "card [number] declined"],
  ["GET https://a.example/x?token=s3cret&page=2", "GET https://a.example/x?token=[redacted]&page=2"],
  ['{"user": "ana", "password": "hunter2", "n": 1}', '{"user": "ana", "password": [redacted], "n": 1}'],
  ["password: hunter2 was refused", "password: [redacted] was refused"],
  ["got eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln", "got [token]"],
  ["using sk_live_abcdefghijklmnop", "using [key]"],
];
const KEPT = ["exit code: 1", "status = 500 after 3 tries", "TypeError: x is not a function\nat pay (cart.js:12:5)", "2026-12-23 22:39:39 loaded"];

describe("page logs", () => {
  it("scrubs secrets and personal values the same way in the widget and on the server", () => {
    for (const [raw, clean] of SECRETS) {
      expect(scrub(raw)).toBe(clean);
      expect(scrubLog(raw)).toBe(clean);
      expect(scrubLog(clean)).toBe(clean); // the server's pass changes nothing more
    }
    for (const s of KEPT) {
      expect(scrub(s)).toBe(s);
      expect(scrubLog(s)).toBe(s);
    }
    expect(scrub("x".repeat(5000))).toHaveLength(1000);
  });

  it("writes console arguments as text, without secret fields or endless objects", () => {
    expect(consoleText(["%cHi%c %s", "color: red", "", "Ana", { a: 1, token: "abc", list: [1, "b"] }]))
      .toBe('Hi Ana {"a": 1, "token": [redacted], "list": [1, "b"]}');
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(consoleText([loop]).length).toBeLessThan(200);
    expect(consoleText([Array.from({ length: 10_000 }, (_, i) => i)]).length).toBeLessThan(400);
    expect(consoleText([new TypeError("no cart")])).toMatch(/^TypeError: no cart/);
  });

  it("keeps the newest lines in order, folds repeats, and forgets on request", () => {
    pushLine("console", "same", "log", 1000);
    pushLine("console", "same", "log", 2000);
    pushRequest("GET", "https://a.example/cart", 500, 12.4, 3000);
    pushLine("error", "boom", undefined, 4000);
    const got = recentLogs();
    expect(got.map(l => l.msg)).toEqual(["same", "GET https://a.example/cart", "boom"]);
    expect(got[0]!.n).toBe(2);
    expect(got[1]).toMatchObject({ kind: "network", status: 500, ms: 12 });
    for (let i = 0; i < 400; i++) pushLine("console", `line ${i} ${"y".repeat(990)}`, "log", 5000 + i);
    const many = recentLogs();
    expect(many.reduce((n, l) => n + l.msg.length, 0)).toBeLessThanOrEqual(100_000);
    expect(many.at(-1)!.msg).toMatch(/^line 399/);
    expect(many.some(l => l.status === 500)).toBe(true); // failures outlive chatter
    clearLogs();
    expect(recentLogs()).toEqual([]);
  });

  it("server drops bad lines, never the feedback", () => {
    const t = "2026-12-23T22:00:00.000Z";
    expect(pageLogsSchema.parse([
      { t, kind: "network", msg: "GET https://a.example/", status: 200, ms: 5.6, junk: 1 },
      { t: "yesterday", kind: "console", msg: "x" }, { t, kind: "nope", msg: "x" }, 7, null,
      { t, kind: "console", level: "shout", msg: "kept" },
    ])).toEqual([
      { t, kind: "network", msg: "GET https://a.example/", status: 200, ms: 6 },
      { t, kind: "console", msg: "kept" },
    ]);
    expect(pageLogsSchema.parse("x")).toBeUndefined();
    expect(pageLogsSchema.parse(Array.from({ length: 900 }, () => ({ t, kind: "console", msg: "m" })))).toHaveLength(500);
  });

  it("calls failures errors", () => {
    expect(isLogError({ kind: "network", status: 0 })).toBe(true);
    expect(isLogError({ kind: "network", status: 404 })).toBe(true);
    expect(isLogError({ kind: "network" })).toBe(false);
    expect(isLogError({ kind: "console", level: "warn" })).toBe(false);
  });
});
