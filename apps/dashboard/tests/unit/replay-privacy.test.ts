import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { retentionDaysForPlan } from "@/lib/replay/sweep";
import * as net from "../../../widget/src/net";
import * as server from "@/lib/replay/net";
import { isLit, netEventsOf } from "@/app/(app)/thread/[shortId]/ReplayNetwork";

// Session replay privacy. The recorder used to keep request + response bodies
// for every fetch/XHR and only redacted JSON-shaped secrets, so a form post
// (password=hunter2) landed in the replay verbatim. Now form, query, JSON and
// header secrets are redacted, and a site can leave headers and bodies out.
// The page URL (each chunk's page_url and rrweb's Meta event) is redacted the
// same way. Replays also used to live forever unless an operator configured
// retention.

// rrweb's recorder needs a DOM; the fake hands its emit callback to the test.
const rr = vi.hoisted(() => ({ emit: (_e: unknown) => {} }));
vi.mock("rrweb", async (importOriginal) => ({
  ...(await importOriginal<typeof import("rrweb")>()),
  record: (opts: { emit: (e: unknown) => void }) => { rr.emit = opts.emit; return () => {}; },
}));

// widget-record.ts registers itself on `window` at load; node has none.
beforeAll(async () => {
  vi.stubGlobal("window", { addEventListener: () => {} });
  await import("../../../widget/src/widget-record");
});

const request = {
  method: "POST",
  url: "https://app.test/session?next=%2Fhome&access_token=tok-123",
  status: 200,
  durationMs: 42,
  reqBody: "user=pat&password=hunter2",
  respText: JSON.stringify({ sessionId: "sess-456", user: "pat" }),
};

describe("replay network capture", () => {
  it("records only method, redacted URL, status and timing when the site leaves contents out", () => {
    const ev = net.toNetEvent(request, false);
    expect(ev).toEqual({
      method: "POST",
      url: "https://app.test/session?next=%2Fhome&access_token=[redacted]",
      status: 200,
      durationMs: 42,
    });
    expect(JSON.stringify(ev)).not.toMatch(/tok-123|hunter2|sess-456/);
  });

  it("keeps bodies but redacts form, query and JSON secrets", () => {
    const form = net.toNetEvent({ ...request, reqBody: new URLSearchParams({ user: "pat", password: "hunter2" }) }, true);
    expect(form.reqBody).toBe("user=pat&password=[redacted]");
    expect(form.respBody).toBe('{"sessionId":"[redacted]","user":"pat"}');

    const json = net.toNetEvent({
      ...request,
      reqBody: JSON.stringify({ login: { email: "pat@acme.test", password: 'hun"ter2' }, apiKey: 12345 }),
      respText: JSON.stringify({ file: "https://cdn.test/f.png?X-Amz-Signature=sig-789&w=200" }),
    }, true);
    expect(json.reqBody).toBe('{"login":{"email":"[email]","password":"[redacted]"},"apiKey":"[redacted]"}');
    expect(json.respBody).toBe('{"file":"https://cdn.test/f.png?X-Amz-Signature=[redacted]&w=200"}');
    expect(JSON.stringify([form, json])).not.toMatch(/tok-123|ter2|sess-456|12345|sig-789/);
  });

  it("redacts URL credentials, fragments and matrix params", () => {
    expect(net.toNetEvent({ ...request, url: "https://pat:pw@api.test/x;jsessionid=abc?q=shoes#id_token=xyz" }, false).url)
      .toBe("https://api.test/x;jsessionid=[redacted]?q=shoes#id_token=[redacted]");
  });
});

describe("headers, shapes and the server's second pass", () => {
  const raw = {
    ...request,
    at: 1_000,
    reqHeaders: [["Authorization", "Bearer abc.def.ghi"], ["X-Api-Key", "k-1"], ["Content-Type", "application/json"], ["X-Trace", "eyJhbGciOiJI.eyJzdWIiOiIx.c2ln"]] as net.NetHeader[],
    respHeaders: [["set-cookie", "sid=1"], ["x-request-id", "1798068724457"], ["location", "/next?token=t-9&page=2"]] as net.NetHeader[],
    reqBody: JSON.stringify({ card: "4242 4242 4242 4242", order: 1798068724457, ssn: "x", note: "ask pat@acme.test, 078-05-1120", key: "sk_live_1234567890ab" }),
    respText: "<user><password>hunter2</password><name>Pat</name></user>",
  };

  it("removes secret headers and secret-shaped values, and keeps ids", () => {
    const ev = net.toNetEvent(raw, true);
    expect(ev.reqHeaders).toEqual([["Authorization", "[redacted]"], ["X-Api-Key", "[redacted]"], ["Content-Type", "application/json"], ["X-Trace", "[token]"]]);
    expect(ev.respHeaders).toEqual([["set-cookie", "[redacted]"], ["x-request-id", "1798068724457"], ["location", "/next?token=[redacted]&page=2"]]);
    expect(JSON.parse(ev.reqBody!)).toEqual({ card: "[card]", order: 1798068724457, ssn: "[redacted]", note: "ask [email], [ssn]", key: "[redacted]" });
    expect(ev.respBody).toBe("<user><password>[redacted]</password><name>Pat</name></user>");
  });

  it("cleans an event the same way on the server, once more and without harm", () => {
    const wrap = (payload: object) => [{ type: 5, timestamp: 2_000, data: { tag: "network", payload } }];
    const cleaned = (payload: object, kinds?: string[]) => (server.cleanNetEvents(wrap(payload), kinds)[0] as { data: { payload: net.NetEvent } }).data.payload;
    const ev = net.toNetEvent(raw, true);
    expect(JSON.parse(JSON.stringify(cleaned(ev)))).toEqual(ev);
    // Straight from someone who skipped the widget.
    const posted = cleaned({ ...ev, url: raw.url, reqHeaders: raw.reqHeaders, respHeaders: raw.respHeaders, reqBody: raw.reqBody, respBody: raw.respText, extra: "x" });
    expect(JSON.parse(JSON.stringify(posted))).toEqual(ev);
    for (const s of [raw.reqBody, raw.respText, "a=1&password=x", '{"token":"a"}\n{"b":2}']) expect(server.redactBody(s)).toBe(net.redactBody(s));
    // The workspace's own rules reach contents too; other events pass untouched.
    expect(cleaned({ ...ev, respBody: "call 212-555-0187" }, ["phone"]).respBody).toBe("call [phone removed]");
    const click = { type: 3, data: { source: 2 }, timestamp: 1 };
    expect(server.cleanNetEvents([click])[0]).toBe(click);
  });

  it("keeps a body it can't check, or one past the cap, out", () => {
    expect(net.toNetEvent({ ...raw, respText: "x".repeat(600_000) }, true).respBody).toBe("[too large: 600 KB]");
    expect(net.toNetEvent({ ...raw, respText: "x".repeat(20_000) }, true).respBody).toHaveLength(10_012);
  });

  it("lights a request from when it was sent, not when it ended", () => {
    const at = (start: number | undefined, end: number, durationMs: number) => ({ timestamp: end, type: 5, data: { tag: "network", payload: { method: "GET", url: "/", status: 200, durationMs, at: start } } });
    const list = netEventsOf([at(undefined, 9_000, 500), at(5_000, 8_000, 2_500), { timestamp: 6_000 }], 1_000);
    expect(list.map(n => n.t)).toEqual([4_000, 7_500]);
    expect([3_900, 4_000, 6_400, 6_600].map(ms => isLit(list[0]!, ms, 1))).toEqual([false, true, true, false]);
    expect(isLit(list[1]!, 9_000, 2)).toBe(true); // a second of watching at 2x
  });
});

describe("replay page URL", () => {
  it("is redacted in the chunk's page_url and in rrweb's Meta event", async () => {
    const href = "https://app.test/reset?token=tok-1&step=2#access_token=at-2";
    const hidden: Array<() => void> = [];
    const sent = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 202 }));
    vi.stubGlobal("location", { href });
    vi.stubGlobal("screen", { width: 1440, height: 900 });
    vi.stubGlobal("document", { visibilityState: "hidden", addEventListener: (_t: string, fn: () => void) => hidden.push(fn) });
    vi.stubGlobal("fetch", sent);

    window.__crumbRecord__!.start({ apiBase: "https://crumb.test", workspaceSlug: "acme", sessionToken: "s-1" });
    rr.emit({ type: 4, data: { href, width: 1440, height: 900 }, timestamp: 1 }); // rrweb Meta
    hidden.forEach(fn => fn()); // tab hidden → flush

    expect(sent).toHaveBeenCalledTimes(1);
    const chunk = JSON.parse(String(sent.mock.calls[0][1].body));
    const redacted = "https://app.test/reset?token=[redacted]&step=2#access_token=[redacted]";
    expect(chunk.page_url).toBe(redacted);
    expect(chunk.events[0].data.href).toBe(redacted);
    expect(JSON.stringify(chunk)).not.toMatch(/tok-1|at-2/);
  });
});

describe("replay retention", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it("defaults to 30 days when unset; overrides still win; 0 keeps forever", () => {
    vi.stubEnv("CRUMB_REPLAY_RETENTION_DAYS", "");
    vi.stubEnv("CRUMB_REPLAY_RETENTION_DAYS_GROWTH", "");
    vi.stubEnv("CRUMB_REPLAY_RETENTION_DAYS_TEAM", "");
    expect(retentionDaysForPlan("growth")).toBe(30);

    vi.stubEnv("CRUMB_REPLAY_RETENTION_DAYS", "90");
    vi.stubEnv("CRUMB_REPLAY_RETENTION_DAYS_GROWTH", "7");
    expect(retentionDaysForPlan("growth")).toBe(7);
    expect(retentionDaysForPlan("team")).toBe(90);

    vi.stubEnv("CRUMB_REPLAY_RETENTION_DAYS", "0");
    expect(retentionDaysForPlan("team")).toBe(0);
  });

  // Compose hands .env to the container through env_file. An environment entry
  // for these would override the operator's "0 = keep forever" with the
  // 30-day default and delete replays anyway.
  it("reaches the docker-compose container", () => {
    const compose = readFileSync(resolve(__dirname, "../../../../docker-compose.yml"), "utf8");
    expect(compose).toMatch(/env_file:\n\s+- path: \.env\n\s+required: false/);
    expect(compose).not.toContain("CRUMB_REPLAY_RETENTION_DAYS:");
  });
});
