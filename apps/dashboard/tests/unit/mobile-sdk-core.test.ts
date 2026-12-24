import { describe, expect, it } from "vitest";
import { Crumb, CrumbError, memoryStorage, backoff, tokenSubject, MAX_QUEUE } from "../../../../sdks/react-native/src/core";
import { contrast, lookOf, wordsOf } from "../../../../sdks/react-native/src/look";
import { STRINGS } from "../../../../sdks/react-native/src/strings";

type Call = { url: string; init: RequestInit };

function fakeFetch(responder: (c: Call, n: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit = {}) => {
    const c = { url, init };
    calls.push(c);
    return responder(c, calls.length);
  }) as unknown as typeof fetch;
  return { f, calls };
}
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const bodyOf = (c: Call) => JSON.parse(String(c.init.body));

describe("mobile SDK core queue", () => {
  it("saves before sending and keeps the report while offline", async () => {
    const storage = memoryStorage();
    const { f, calls } = fakeFetch(() => { throw new TypeError("Network request failed"); });
    let t = 1_000_000;
    const c = new Crumb({ baseUrl: "https://c.test/", storage, fetch: f, now: () => t });
    c.identify({ token: () => "tok" });
    const { ref } = await c.submit({ type: "bug", title: "  Checkout spins  " });
    await c.flush();
    expect(calls.length).toBe(1);
    expect(await c.pending()).toBe(1);
    const saved = JSON.parse(storage.data.get("crumb.queue.v1")!);
    expect(saved[0]).toMatchObject({ ref, title: "Checkout spins", tries: 1, nextAt: t + 5_000 });

    // Not due yet: no request.
    await c.flush();
    expect(calls.length).toBe(1);
    // force (network came back) sends now.
    await c.flush({ force: true });
    expect(calls.length).toBe(2);
  });

  it("sends with the same client_ref on every try, plus device context and written_at", async () => {
    let t = Date.parse("2026-12-21T08:00:00Z");
    const { f, calls } = fakeFetch((_c, n) => (n === 1 ? json(503, {}) : json(201, { short_id: "FB-7" })));
    const sent: string[] = [];
    const c = new Crumb({
      baseUrl: "https://c.test", storage: memoryStorage(), fetch: f, now: () => t,
      context: { platform: "ios", os: "iOS 26.1", device: "iPhone 16", appVersion: "4.2.1" },
      onSent: r => sent.push(r.shortId),
    });
    c.identify({ token: () => "tok" });
    await c.submit({ type: "idea", title: "Dark mode" });
    await c.flush();
    t += 60_000;
    await c.flush();
    expect(calls.length).toBe(2);
    expect(bodyOf(calls[0]!).client_ref).toBe(bodyOf(calls[1]!).client_ref);
    expect(bodyOf(calls[1]!).context).toMatchObject({
      platform: "ios", os: "iOS 26.1", device: "iPhone 16", app_version: "4.2.1", written_at: "2026-12-21T08:00:00.000Z",
    });
    expect(calls[1]!.url).toBe("https://c.test/api/v1/items");
    expect((calls[1]!.init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    expect(sent).toEqual(["FB-7"]);
    expect(await c.pending()).toBe(0);
  });

  it("asks for a fresh token once on 401", async () => {
    const tokens = ["old", "new"];
    const { f, calls } = fakeFetch(c =>
      (c.init.headers as Record<string, string>).Authorization === "Bearer old" ? json(401, { error: "token_expired" }) : json(201, { short_id: "FB-1" }));
    const c = new Crumb({ baseUrl: "https://c.test", storage: memoryStorage(), fetch: f });
    c.identify({ token: () => tokens.shift()! });
    await c.submit({ type: "bug", title: "x" });
    await c.flush();
    expect(calls.length).toBe(2);
    expect(await c.pending()).toBe(0);
  });

  it("drops a report Crumb can never accept, keeps going with the next", async () => {
    const dropped: string[] = [];
    const { f, calls } = fakeFetch((_c, n) => (n === 1 ? json(403, { error: "submitter_blocked" }) : json(201, { short_id: "FB-2" })));
    const storage = memoryStorage();
    // Queue two while there is no identity, so nothing sends yet.
    const c = new Crumb({ baseUrl: "https://c.test", storage, fetch: f, onDropped: r => dropped.push(r.error) });
    await c.submit({ type: "bug", title: "one" });
    await c.submit({ type: "bug", title: "two" });
    c.identify({ token: () => "t" });
    await c.flush();
    expect(dropped).toEqual(["submitter_blocked"]);
    expect(await c.pending()).toBe(0);
    expect(calls.map(x => bodyOf(x).title)).toEqual(["one", "two"]);
  });

  it("uses email identity on self-host and caps the queue", async () => {
    const { f, calls } = fakeFetch(() => { throw new Error("offline"); });
    const c = new Crumb({ baseUrl: "https://c.test", workspace: "southbeam", storage: memoryStorage(), fetch: f });
    c.identify({ email: "maya@acme.test", company: "Acme" });
    for (let i = 0; i < MAX_QUEUE + 3; i++) await c.submit({ type: "idea", title: `t${i}` });
    expect(await c.pending()).toBe(MAX_QUEUE);
    expect(bodyOf(calls[0]!)).toMatchObject({ workspace_slug: "southbeam", account_user_email: "maya@acme.test", account_name: "Acme" });
  });

  it("survives a restart: a new instance sends what the old one saved", async () => {
    const storage = memoryStorage();
    const off = fakeFetch(() => { throw new Error("offline"); });
    const a = new Crumb({ baseUrl: "https://c.test", storage, fetch: off.f });
    a.identify({ token: () => "t" });
    await a.submit({ type: "question", title: "Where is export?" });
    await a.flush();
    const on = fakeFetch(() => json(201, { short_id: "FB-3" }));
    const b = new Crumb({ baseUrl: "https://c.test", storage, fetch: on.f });
    b.identify({ token: () => "t" });
    expect(await b.flush({ force: true })).toEqual({ sent: 1, left: 0 });
  });

  it("waits 5 s doubling, at most 30 min", () => {
    expect([1, 2, 3, 20].map(backoff)).toEqual([5_000, 10_000, 20_000, 30 * 60_000]);
  });

  it("sends a one-tap reaction to /api/v1/reactions", async () => {
    const { f, calls } = fakeFetch(() => json(201, { id: "sig-1" }));
    const c = new Crumb({ baseUrl: "https://c.test", storage: memoryStorage(), fetch: f, context: { platform: "ios", appVersion: "4.2.1" } });
    c.identify({ token: () => "t" });
    await c.react("  Checkout ", "down", "Too many steps");
    await c.flush();
    expect(calls[0]!.url).toBe("https://c.test/api/v1/reactions");
    expect(bodyOf(calls[0]!)).toMatchObject({ target: "Checkout", reaction: "down", comment: "Too many steps", context: { platform: "ios", app_version: "4.2.1" } });
    expect(typeof bodyOf(calls[0]!).client_ref).toBe("string");
    expect(await c.pending()).toBe(0);
  });

  it("uploads a voice note once, then files it, even when the second step fails first", async () => {
    let filed = 0;
    const { f, calls } = fakeFetch(c => {
      if (c.url.endsWith("/api/v1/uploads")) return json(201, { id: "11111111-2222-4333-8444-555555555555" });
      filed++;
      return filed === 1 ? json(502, {}) : json(201, { short_id: "FB-9" });
    });
    const c = new Crumb({
      baseUrl: "https://c.test", storage: memoryStorage(), fetch: f,
      readFile: async (_uri, mime) => new Blob([new Uint8Array([1, 2, 3])], { type: mime }),
    });
    c.identify({ token: () => "t" });
    await c.submitVoice({ fileUri: "file:///tmp/v.m4a" });
    await c.flush();
    await c.flush({ force: true });
    expect(calls.map(x => x.url.replace("https://c.test", ""))).toEqual(["/api/v1/uploads", "/api/v1/items", "/api/v1/items"]);
    const form = calls[0]!.init.body as FormData;
    expect((form.get("file") as File).type).toBe("audio/mp4");
    expect((form.get("file") as File).name).toBe("voice-note.m4a");
    expect(bodyOf(calls[2]!)).toMatchObject({ voice: true, title: "Voice note", attachment_ids: ["11111111-2222-4333-8444-555555555555"] });
    expect(await c.pending()).toBe(0);
  });

  const jwt = (sub: string) => `h.${Buffer.from(JSON.stringify({ sub })).toString("base64url")}.s`;
  const readFile = async (_uri: string, mime: string) => new Blob([new Uint8Array([1])], { type: mime });

  it("uploads screenshots first, then files the report with their ids", async () => {
    let n = 0;
    const { f, calls } = fakeFetch(c => (c.url.endsWith("/uploads") ? json(201, { id: `att-${++n}` }) : json(201, { short_id: "FB-1" })));
    const c = new Crumb({ baseUrl: "https://c.test", storage: memoryStorage(), fetch: f, readFile });
    c.identify({ token: () => "t" });
    await c.submit({ type: "bug", title: "x", files: [{ uri: "a", mime: "image/png" }, { uri: "b" }] });
    await c.flush();
    expect(bodyOf(calls[2]!).attachment_ids).toEqual(["att-1", "att-2"]);
    expect(await c.pending()).toBe(0);
  });

  it("sends the words even when a picture is refused, and does not upload twice", async () => {
    let filed = 0;
    const { f, calls } = fakeFetch((c, n) => {
      if (c.url.endsWith("/uploads")) return n === 1 ? json(413, { error: "file_too_large" }) : json(201, { id: "att-2" });
      return ++filed === 1 ? json(503, {}) : json(201, { short_id: "FB-1" });
    });
    const c = new Crumb({ baseUrl: "https://c.test", storage: memoryStorage(), fetch: f, readFile });
    c.identify({ token: () => "t" });
    await c.submit({ type: "bug", title: "x", files: [{ uri: "big" }, { uri: "ok" }] });
    await c.flush();
    await c.flush({ force: true });
    expect(calls.map(x => x.url.split("/v1/")[1])).toEqual(["uploads", "uploads", "items", "items"]);
    expect(bodyOf(calls[3]!).attachment_ids).toEqual(["att-2"]);
  });

  it("leaves type out of a voice note nobody typed, and falls back to idea on an older server", async () => {
    const { f, calls } = fakeFetch(c => {
      if (c.url.endsWith("/uploads")) return json(201, { id: "a" });
      return bodyOf(c).type ? json(201, { short_id: "FB-1" }) : json(400, { error: "invalid_type" });
    });
    const c = new Crumb({ baseUrl: "https://c.test", storage: memoryStorage(), fetch: f, readFile });
    c.identify({ token: () => "t" });
    await c.submitVoice({ fileUri: "v" });
    await c.flush();
    expect(calls.slice(1).map(x => bodyOf(x).type)).toEqual([undefined, "idea"]);
    expect(await c.pending()).toBe(0);
  });

  it("never sends one person's report as the next person on a shared phone", async () => {
    const { f, calls } = fakeFetch((_c, n) => { if (n === 1) throw new Error("offline"); return json(201, { short_id: "FB-1" }); });
    const c = new Crumb({ baseUrl: "https://c.test", storage: memoryStorage(), fetch: f });
    c.identify({ token: () => jwt("ana@a.test"), user: "ana@a.test" });
    await c.submit({ type: "bug", title: "from Ana" });
    await c.flush();
    c.identify({ token: () => jwt("bo@b.test") });
    await c.flush({ force: true });
    expect(calls.length).toBe(1);
    expect(await c.waiting()).toEqual([]);
    c.identify({ token: () => jwt("ana@a.test") });
    await c.flush({ force: true });
    expect(calls.length).toBe(2);
    expect(await c.pending()).toBe(0);
  });

  it("reads a thread, marks it read, and replies with a file", async () => {
    const at = "2026-12-24T10:00:00.000Z";
    const { f, calls } = fakeFetch(c => {
      if (c.url.endsWith("/uploads")) return json(201, { id: "att-1" });
      if (c.url.endsWith("/items")) return json(200, { items: [{ short_id: "FB-1", title: "x", status: "open", updated_at: at, last_vendor_reply_at: at }] });
      if (c.init.method === "POST") return json(201, { id: "r" });
      return json(200, { item: { short_id: "FB-1", title: "x", type: "bug", status: "open" }, workspace: { name: "Acme" }, messages: [{ id: "m", kind: "vendor", author_name: "Lina", body: "Hi", created_at: at, attachments: [] }] });
    });
    const c = new Crumb({ baseUrl: "https://c.test", storage: memoryStorage(), fetch: f, readFile });
    c.identify({ token: () => "t" });
    expect(await c.unreadCount()).toBe(1);
    expect(await c.thread("FB-1")).toMatchObject({ team: "Acme", messages: [{ fromTeam: true, author: "Lina" }] });
    expect(await c.unreadCount()).toBe(0);
    await c.reply("FB-1", " Thanks ", [{ uri: "p" }]);
    expect(bodyOf(calls.at(-1)!)).toEqual({ body: "Thanks", attachment_ids: ["att-1"] });
  });

  it("says why a call failed", async () => {
    const { f } = fakeFetch(() => json(403, { error: "submitter_blocked" }));
    const c = new Crumb({ baseUrl: "https://c.test", storage: memoryStorage(), fetch: f });
    await expect(c.myRequests()).rejects.toEqual(new CrumbError("not_identified"));
    c.identify({ token: () => "t" });
    await expect(c.reply("FB-1", "x")).rejects.toMatchObject({ code: "submitter_blocked", status: 403 });
  });

  it("reads the subject of a token", () => {
    expect(tokenSubject(jwt("zoë@é.test"))).toBe("zoë@é.test");
    expect(tokenSubject("nonsense")).toBeUndefined();
  });
});

describe("mobile SDK screens: colors, words, outcome", () => {
  it("tells sent, waiting and refused apart", async () => {
    let answer = json(503, {});
    const c = new Crumb({ baseUrl: "https://c.test", storage: memoryStorage(), fetch: fakeFetch(() => answer.clone()).f });
    c.identify({ token: () => "tok" });
    const { ref } = await c.submit({ type: "bug", title: "x" });
    await c.flush();
    expect(await c.state(ref)).toEqual({ is: "waiting" });
    answer = json(201, { short_id: "FB-1" });
    await c.flush({ force: true });
    expect(await c.state(ref)).toEqual({ is: "sent" });
    answer = json(403, { error: "submitter_blocked" });
    const no = await c.submit({ type: "bug", title: "y" });
    await c.flush();
    expect(await c.state(no.ref)).toEqual({ is: "refused", code: "submitter_blocked" });
  });

  it("does not call an old reply news on a new phone", async () => {
    const at = "2026-12-01T10:00:00.000Z";
    const items = { items: [{ short_id: "FB-1", title: "x", status: "open", updated_at: at, last_vendor_reply_at: at }] };
    const on = (day: string) => {
      const c = new Crumb({ baseUrl: "https://c.test", storage: memoryStorage(), fetch: fakeFetch(() => json(200, items)).f, now: () => Date.parse(day) });
      c.identify({ token: () => "tok" });
      return c.unreadCount();
    };
    expect(await on("2026-12-10T00:00:00Z")).toBe(1);
    expect(await on("2026-12-20T00:00:00Z")).toBe(0);
  });

  it("registers the phone for push, and forgets it", async () => {
    const { f, calls } = fakeFetch((_c, n) => (n === 1 ? json(401, {}) : json(200, { ok: true })));
    const c = new Crumb({ baseUrl: "https://c.test", storage: memoryStorage(), fetch: f, context: { platform: "ios", locale: "fr-CA" } });
    await expect(c.registerPush("fcm-1")).rejects.toMatchObject({ code: "not_identified" });
    c.identify({ token: () => "tok" });
    await c.registerPush("fcm-1");
    expect(bodyOf(calls[1]!)).toEqual({ token: "fcm-1", platform: "ios", locale: "fr-CA" });
    await c.unregisterPush("fcm-1");
    expect(calls[2]).toMatchObject({ url: "https://c.test/api/v1/devices", init: { method: "DELETE" } });
  });

  it("keeps buttons readable in any color, light and dark", () => {
    for (const accent of [null, "#2F5BFF", "#fff", "#000", "#FFD400", "#5B2EE5", "nope"]) {
      for (const dark of [false, true]) {
        const l = lookOf(accent, dark);
        expect(contrast(l.fill, l.onFill), `${accent} ${dark}`).toBeGreaterThanOrEqual(4.4);
        expect(contrast(l.fill, l.ground)).toBeGreaterThanOrEqual(1.25);
      }
    }
    expect(lookOf("#2F5BFF", false).fill).toBe("#1D5540");
  });

  it("finds the closest language", () => {
    expect(wordsOf("de-AT").t("send")).toBe(STRINGS.de!.send);
    expect(wordsOf("xx").tag).toBe("en");
    expect(wordsOf("en").error(new CrumbError("offline"))).toBe(STRINGS.en!.errOffline);
  });

  it("has every word in every language", () => {
    const keys = Object.keys(STRINGS.en!);
    for (const [tag, table] of Object.entries(STRINGS)) expect(Object.keys(table), tag).toEqual(keys);
  });
});
