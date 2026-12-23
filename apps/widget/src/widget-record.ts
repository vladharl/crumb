// rrweb recorder shim — bundled separately from widget.js so the launcher
// renders before rrweb's full-DOM snapshot kicks in. Built via the
// `build:record` esbuild entry; exposed on `window.__crumbRecord__` and
// driven by the main widget once `/me` confirms `session_record_enabled`.
//
// Two modes. buffer(): before the customer consents, the last two minutes
// stay in this tab's memory; nothing is sent or stored. start(): consent
// sends those minutes as the session's first chunk, then records on and
// uploads as it goes. stop(): consent withdrawn, everything unsent dropped.

import { record, EventType, type eventWithTime } from "rrweb";
import { currentOs, readOs } from "./os";
import { MAX_READ, toNetEvent, type NetHeader, type RawNet } from "./net";
import { redactUrl } from "./redact";

type BufferOpts = {
  apiBase: string;
  workspaceSlug: string;
  /** Requests record with headers, payload and response, unless the host set
   *  data-record-network-bodies="false" on the widget script tag. */
  captureBodies?: boolean;
};
type StartOpts = BufferOpts & { sessionToken: string };

// Hard caps. Match the server in `lib/replay/ingest.ts` — when the server
// returns 413, the recorder also self-trips here so we stop pushing chunks
// that will just bounce back.
const MAX_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_EVENT_COUNT = 5000;
const MAX_DURATION_MS = 30 * 60 * 1000;  // 30 minutes

const FLUSH_EVENT_THRESHOLD = 50;
const FLUSH_MS = 5_000;

// The pre-consent window: the last two minutes, bounded by events and bytes.
// While buffering, rrweb takes a fresh full snapshot after a minute or 500
// changes, so old stretches can go whole: a stretch replays only from its own
// snapshot.
const WINDOW_MS = 2 * 60_000;
const WINDOW_EVENTS = 1000;
const WINDOW_BYTES = 2 * 1024 * 1024;
// An idle tab takes no snapshots, so its last one can be long past; consent
// sends stretches that began at most this far back (the server caps a
// session at 30 minutes, start to end).
const WINDOW_LOOKBACK_MS = 5 * 60_000;

// Browsers refuse a keepalive request over 64 KiB (and a chunk with a full
// snapshot is usually bigger), so only small chunks ask for it.
const KEEPALIVE_MAX_BYTES = 60_000;

// Network capture: cap the count and the size of all headers and bodies (one
// body's cap is in net.ts), so requests can't use up the session's caps, or a
// stretch of the pre-consent window, on their own.
const MAX_NET_EVENTS = 500;
const MAX_NET_CHARS = 3_000_000;
const WINDOW_NET_CHARS = 400_000;
// A response still arriving after this records without its text.
const READ_MS = 5_000;

// One stretch of the window: a full snapshot and what followed it. `full`: it
// hit the caps on its own, so it keeps its start and drops the rest.
export type Stretch = { at: number; events: eventWithTime[]; bytes: number; full?: boolean };

type State = {
  opts: BufferOpts;
  // The tab's session once the customer consented. Null while buffering:
  // nothing leaves the page.
  token: string | null;
  window: Stretch[];
  stopRecorder: (() => void) | null;
  buffer: eventWithTime[];
  bufferBytes: number;
  sequence: number;
  startedAtMs: number;
  totalEvents: number;
  totalBytes: number;
  flushTimer: ReturnType<typeof setTimeout> | null;
  stopped: boolean;
  netCount: number;
  netChars: number;
  restoreNetwork: (() => void) | null;
};

let state: State | null = null;
// Chunk uploads still on the wire, so flush() can wait for them.
const sending = new Set<Promise<void>>();

// Cheap byte count: rrweb events are JSON-shaped, and characters ≈ bytes for
// the ASCII-heavy payloads we ship.
const size = (e: eventWithTime): number => JSON.stringify(e).length + 1;
const iso = (ms: number): string => new Date(ms).toISOString();

// Add one event to the pre-consent window, dropping the oldest stretches once
// newer ones cover the last two minutes, or to stay within the caps.
export function keepRecent(w: Stretch[], e: eventWithTime, isCheckout?: boolean): void {
  // A checkout opens with a Meta event (then its full snapshot).
  if (!w.length || (isCheckout && e.type === EventType.Meta)) w.push({ at: e.timestamp, events: [], bytes: 0 });
  const n = size(e);
  const over = (): boolean => {
    let events = 1, bytes = n;
    for (const s of w) { events += s.events.length; bytes += s.bytes; }
    return events > WINDOW_EVENTS || bytes > WINDOW_BYTES;
  };
  while (w.length > 1 && (w[1]!.at <= e.timestamp - WINDOW_MS || over())) w.shift();
  const last = w[w.length - 1]!;
  if (last.full || over()) { last.full = true; return; }
  last.events.push(e);
  last.bytes += n;
}

// Reloads continue the tab's session (the widget keeps its token in
// sessionStorage), so its chunk numbers carry on too: the server refuses a
// number it already has.
const SEQ_KEY = "crumb_replay_seq";
function savedSequence(token: string): number {
  try {
    const [t, n] = (sessionStorage.getItem(SEQ_KEY) ?? "").split(":");
    return t === token ? Number(n) || 0 : 0;
  } catch { return 0; }
}
function saveSequence(token: string, next: number): void {
  try { sessionStorage.setItem(SEQ_KEY, `${token}:${next}`); } catch { /* storage blocked: a reload may repeat numbers */ }
}

function scheduleFlush() {
  if (!state || state.flushTimer) return;
  state.flushTimer = setTimeout(() => { void flush(); }, FLUSH_MS);
}

// Stop recording. The state stays (stopped) so its session can still be
// linked; stop() is the one that forgets it.
function halt(s: State) {
  s.stopped = true;
  if (s.flushTimer) { clearTimeout(s.flushTimer); s.flushTimer = null; }
  try { s.stopRecorder?.(); } catch { /* ignore */ }
  try { s.restoreNetwork?.(); } catch { /* ignore */ }
  s.stopRecorder = null;
  s.restoreNetwork = null;
}

function flush(final = false): Promise<void> {
  const s = state;
  // Nothing leaves the page before consent.
  if (!s?.token || s.stopped || s.buffer.length === 0) return Promise.resolve();
  if (s.flushTimer) { clearTimeout(s.flushTimer); s.flushTimer = null; }

  const events = s.buffer;
  const sequence = s.sequence;
  s.totalEvents += events.length;
  s.totalBytes += s.bufferBytes;
  s.buffer = [];
  s.bufferBytes = 0;
  s.sequence += 1;
  saveSequence(s.token, s.sequence);

  const body = JSON.stringify({
    workspace_slug: s.opts.workspaceSlug,
    sequence,
    // The events' own times: the pre-consent window starts minutes back.
    started_at: iso(events[0]!.timestamp),
    ended_at: iso(events[events.length - 1]!.timestamp),
    // The page URL can carry a reset ?token= or an OAuth #access_token, and it
    // lands in the manifest and the AI summary: same redaction as requests.
    page_url: redactUrl(location.href),
    user_agent: navigator.userAgent,
    os: currentOs(),
    viewport_w: window.innerWidth,
    viewport_h: window.innerHeight,
    screen_w: screen.width,
    screen_h: screen.height,
    events,
  });

  const url = `${s.opts.apiBase}/api/v1/replay-sessions/${encodeURIComponent(s.token)}/chunks`;

  if (final && typeof navigator.sendBeacon === "function") {
    // sendBeacon is the only transport that reliably survives `pagehide`.
    // It only accepts simple types; a Blob with the right content-type works
    // and keeps the request shape identical to the normal POST path.
    try {
      const blob = new Blob([body], { type: "application/json" });
      navigator.sendBeacon(url, blob);
    } catch { /* host page may CSP-block beacon; nothing we can do here */ }
    return Promise.resolve();
  }

  const sent = (async () => {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        // keepalive lets a small chunk finish even if the tab is closing in
        // the gap between visibilitychange and pagehide.
        keepalive: new Blob([body]).size <= KEEPALIVE_MAX_BYTES,
      });
      if (res.status === 413 || res.status === 410 || res.status === 403) {
        // Server says we're capped, Cloud-disabled, or this workspace has the
        // feature off — stop trying so we don't burn quota or rate-limit slots.
        // (Unless this tab has since moved on to a fresh session.)
        if (state === s) halt(s);
      }
    } catch {
      // Network blips: drop this chunk on the floor rather than retrying. v1
      // tolerates some loss; aggressive retry would amplify outages and burn
      // the per-IP rate-limit budget on the way back up.
    }
  })();
  sending.add(sent);
  void sent.then(() => { sending.delete(sent); });
  return sent;
}

function emit(e: eventWithTime, isCheckout?: boolean) {
  if (!state || state.stopped) return;
  // rrweb's Meta event records the page URL too (see page_url in flush).
  if (e.type === EventType.Meta) e.data.href = redactUrl(e.data.href);
  if (!state.token) { if (isCheckout && e.type === EventType.Meta) state.netChars = 0; keepRecent(state.window, e, isCheckout); return; }
  state.buffer.push(e);
  // Approximate the new bytes without re-summing the whole buffer each time.
  state.bufferBytes += size(e);

  // Self-trip on caps (size, count, duration): send what we have and stop the
  // recorder so we don't keep buffering events we'll never ship.
  const elapsed = Date.now() - state.startedAtMs;
  const overSize = state.totalBytes + state.bufferBytes >= MAX_SIZE_BYTES;
  const overEvents = state.totalEvents + state.buffer.length >= MAX_EVENT_COUNT;
  const overDuration = elapsed >= MAX_DURATION_MS;
  if (overSize || overEvents || overDuration) {
    const s = state;
    void flush();
    halt(s);
    return;
  }

  if (state.buffer.length >= FLUSH_EVENT_THRESHOLD) {
    void flush();
  } else {
    scheduleFlush();
  }
}

// ─── network capture ─────────────────────────────────────
// Patches fetch + XHR to record one rrweb custom event per request. Events
// ride the same rrweb stream via addCustomEvent, so they chunk/store/align on
// the timeline for free. The player extracts them by `data.tag === "network"`.
//
// Privacy: what stays of a request is decided in net.ts; both wrappers route
// through it. Browsers don't show a page its cookies or the headers they add
// themselves (User-Agent, Origin), and for another site's answer only the
// headers that site exposes.

function isTextContentType(ct: string): boolean {
  return /json|text|xml|form-urlencoded|javascript/i.test(ct) && !/event-stream/i.test(ct);
}

const list = (h: HeadersInit | undefined): NetHeader[] => {
  const out: NetHeader[] = [];
  try { new Headers(h).forEach((v, k) => { out.push([k, v]); }); } catch { /* not headers: fetch throws on them too */ }
  return out;
};

// Why a response has no text on the recording, or undefined when it should.
function unread(contentType: string, length: number): string | undefined {
  if (contentType && !isTextContentType(contentType)) return `[${contentType.split(";")[0]!.slice(0, 100)}]`;
  return length > MAX_READ ? `[too large: ${Math.round(length / 1000)} KB]` : undefined;
}

// The text of a copied response. Gives up on one that is too large or still
// open after a few seconds, so a stream never holds its request back.
async function readText(res: Response): Promise<Pick<RawNet, "respText" | "respNote">> {
  const reader = res.body?.getReader();
  if (!reader) return {};
  const decoder = new TextDecoder();
  let text = "";
  let late: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>(done => { late = setTimeout(() => done(null), READ_MS); });
  try {
    for (;;) {
      const part = await Promise.race([reader.read(), timeout]);
      if (!part) return { respNote: "[still loading]" };
      if (part.done) return { respText: text + decoder.decode() };
      text += decoder.decode(part.value, { stream: true });
      if (text.length > MAX_READ) return { respNote: `[too large: over ${MAX_READ / 1000} KB]` };
    }
  } finally {
    clearTimeout(late);
    void reader.cancel().catch(() => {});
  }
}

const bodiesOn = (): boolean => state?.opts.captureBodies === true;

function recordNet(r: RawNet): void {
  if (!state || state.stopped) return;
  try { r.url = new URL(r.url, document.baseURI).href; } catch { /* keep it as the page wrote it */ }
  // The count caps a session; the window's own caps bound it before consent.
  if (state.token) {
    if (state.netCount >= MAX_NET_EVENTS) return;
    state.netCount += 1;
  }
  let ev = toNetEvent(r, bodiesOn());
  const chars = JSON.stringify(ev).length;
  if (state.netChars + chars > (state.token ? MAX_NET_CHARS : WINDOW_NET_CHARS)) ev = toNetEvent(r, false);
  else state.netChars += chars;
  try { record.addCustomEvent("network", ev); } catch { /* recorder gone */ }
}

type XhrMeta = { method: string; url: string; started: number; headers: NetHeader[]; body?: unknown };
interface XhrWithMeta extends XMLHttpRequest { __crumbNet?: XhrMeta }

function patchNetwork(apiBase: string): () => void {
  const skip = (u: string): boolean => !u || u.startsWith(apiBase) || /^(data|blob):/i.test(u);

  const origFetch = window.fetch;
  window.fetch = function (this: unknown, ...args: Parameters<typeof fetch>): Promise<Response> {
    const [input, init] = args;
    let url = ""; let method = "GET";
    try {
      url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      // `||` (not `??`) so an empty/absent method falls through to GET.
      method = (init?.method || (typeof input !== "string" && !(input instanceof URL) ? input.method : "") || "GET").toUpperCase();
    } catch { /* leave defaults */ }
    if (skip(url)) return origFetch.apply(this, args);
    const at = Date.now();
    let reqHeaders: NetHeader[] = [];
    let reqBody: unknown = init?.body;
    if (bodiesOn()) {
      const req = typeof input !== "string" && !(input instanceof URL) ? input : null;
      reqHeaders = list(init?.headers ?? req?.headers);
      // A Request carries its own payload: copy it before fetch uses it up.
      if (req?.body && !init?.body && !unread(req.headers.get("content-type") ?? "", 0)) {
        try { reqBody = readText(req.clone() as unknown as Response); } catch { /* already used */ }
      }
    }
    // The rest is read in the background: the page never waits for it.
    const done = async (r: Omit<RawNet, "at" | "method" | "url" | "durationMs" | "reqHeaders" | "reqBody">, copy?: Response): Promise<void> => {
      const seen: RawNet = { at, method, url, durationMs: Date.now() - at, reqHeaders, ...r };
      if (reqBody instanceof Promise) {
        const got = await (reqBody as ReturnType<typeof readText>).catch(() => ({}) as Awaited<ReturnType<typeof readText>>);
        seen.reqBody = got.respText ?? got.respNote;
      } else seen.reqBody = reqBody;
      if (copy) Object.assign(seen, await readText(copy).catch(() => ({})));
      recordNet(seen);
    };
    return origFetch.apply(this, args).then(
      (res) => {
        let copy: Response | undefined;
        let respNote: string | undefined;
        if (bodiesOn()) {
          respNote = unread(res.headers.get("content-type") ?? "", Number(res.headers.get("content-length")) || 0);
          if (!respNote && res.body) try { copy = res.clone(); } catch { /* already used */ }
        }
        void done({ status: res.status, respHeaders: bodiesOn() ? list(res.headers) : undefined, respNote }, copy);
        return res;
      },
      (err: unknown) => {
        void done({ status: 0, error: err instanceof Error ? err.message : String(err) });
        throw err;
      },
    );
  };

  // Cast the assignments: XHR.open/send are overloaded, and a wrapper can't
  // structurally satisfy both overloads — so we type the wrapper loosely and
  // assert it back to the prototype's type.
  const origOpen = XMLHttpRequest.prototype.open as (...a: unknown[]) => void;
  const origHeader = XMLHttpRequest.prototype.setRequestHeader;
  const origSend = XMLHttpRequest.prototype.send as (...a: unknown[]) => void;
  XMLHttpRequest.prototype.open = function (this: XhrWithMeta, ...args: unknown[]) {
    const url = args[1];
    this.__crumbNet = {
      method: String(args[0] ?? "GET").toUpperCase(),
      url: typeof url === "string" ? url : url instanceof URL ? url.href : String(url),
      started: 0,
      headers: [],
    };
    return origOpen.apply(this, args);
  } as typeof XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.setRequestHeader = function (this: XhrWithMeta, name: string, value: string) {
    this.__crumbNet?.headers.push([String(name), String(value)]);
    return origHeader.call(this, name, value);
  };
  XMLHttpRequest.prototype.send = function (this: XhrWithMeta, ...args: unknown[]) {
    const meta = this.__crumbNet;
    if (meta && !skip(meta.url)) {
      meta.started = Date.now();
      meta.body = args[0];
      this.addEventListener("loadend", () => {
        const seen: RawNet = { at: meta.started, method: meta.method, url: meta.url, status: this.status, durationMs: Date.now() - meta.started, reqHeaders: meta.headers, reqBody: meta.body };
        if (bodiesOn()) {
          try {
            seen.respHeaders = this.getAllResponseHeaders().trim().split(/[\r\n]+/).filter(Boolean).map(l => {
              const i = l.indexOf(":");
              return [l.slice(0, i), l.slice(i + 1).trim()];
            });
            seen.respNote = unread(this.getResponseHeader("content-type") ?? "", 0);
            if (!seen.respNote && (this.responseType === "" || this.responseType === "text")) seen.respText = String(this.responseText ?? "");
            else if (!seen.respNote && this.responseType === "json" && this.response != null) seen.respText = JSON.stringify(this.response);
          } catch { /* cross-origin response text may throw */ }
        }
        recordNet(seen);
      }, { once: true });
    }
    return origSend.apply(this, args);
  } as typeof XMLHttpRequest.prototype.send;

  return () => {
    window.fetch = origFetch;
    XMLHttpRequest.prototype.open = origOpen as typeof XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.setRequestHeader = origHeader;
    XMLHttpRequest.prototype.send = origSend as typeof XMLHttpRequest.prototype.send;
  };
}

// rrweb config:
//   - maskAllInputs, email and password named too: every input is masked.
//   - blockClass on shadow host + any `.crumb-block` opt-out: stops the
//     recorder from recording its own widget UI (recursive replay).
//   - maskTextClass `.crumb-mask`: vendor-side opt-out for text content.
//   - sampling: trim mousemove + scroll to a tolerable cadence.
//   - checkouts only while buffering: uploaded, they'd fill the session's caps.
function startRrweb(buffering: boolean): (() => void) | null {
  return record({
    emit,
    checkoutEveryNms: buffering ? WINDOW_MS / 2 : undefined,
    checkoutEveryNth: buffering ? WINDOW_EVENTS / 2 : undefined,
    maskAllInputs: true,
    maskInputOptions: { password: true, email: true },
    blockClass: "crumb-block",
    blockSelector: "#crumb-widget",
    maskTextClass: "crumb-mask",
    sampling: { mousemove: 50, scroll: 100, input: "last" },
  }) ?? null;
}

let listening = false;

function begin(opts: BufferOpts, token: string | null) {
  state = {
    opts,
    token,
    window: [],
    stopRecorder: null,
    buffer: [],
    bufferBytes: 0,
    sequence: token ? savedSequence(token) : 0,
    startedAtMs: Date.now(),
    totalEvents: 0,
    totalBytes: 0,
    flushTimer: null,
    stopped: false,
    netCount: 0,
    netChars: 0,
    restoreNetwork: null,
  };
  void readOs();
  state.stopRecorder = startRrweb(!token);

  // Capture network calls (excluding our own chunk POSTs to apiBase).
  try { state.restoreNetwork = patchNetwork(opts.apiBase); } catch { state.restoreNetwork = null; }

  // Flush opportunities: tab hidden, page hide. `pagehide` is the last
  // reliable signal before navigation; we use sendBeacon there because regular
  // fetch may be canceled mid-flight on most browsers. Once per page: they
  // act on whichever session is current.
  if (listening) return;
  listening = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flush();
  });
  window.addEventListener("pagehide", () => { void flush(true); });
}

// Before consent: keep the last two minutes in memory, send nothing.
function buffer(opts: BufferOpts) {
  if (!state) begin(opts, null);
}

// The customer consented: record under this tab's session and upload.
function start(opts: StartOpts) {
  if (!state) { begin(opts, opts.sessionToken); return; }
  if (state.token || state.stopped) return; // already this tab's session
  // Buffering: the window goes first, then a fresh snapshot (the recorder
  // restarts without checkouts) and everything after it.
  const s = state;
  s.opts = opts;
  s.token = opts.sessionToken;
  s.sequence = savedSequence(opts.sessionToken);
  const since = Date.now() - WINDOW_LOOKBACK_MS;
  for (const st of s.window) {
    if (st.at < since) continue;
    for (const e of st.events) s.buffer.push(e);
    s.bufferBytes += st.bytes;
  }
  s.window = [];
  s.startedAtMs = s.buffer[0]?.timestamp ?? Date.now();
  try { s.stopRecorder?.(); } catch { /* ignore */ }
  s.stopRecorder = startRrweb(false);
  void flush();
}

// Consent withdrawn (or the customer signed out): stop, and drop everything
// not yet sent. A later buffer() or start() begins afresh.
function stop() {
  if (!state) return;
  halt(state);
  state = null;
}

// Everything recorded so far, sent and answered: the widget waits on this
// before a submission links the session.
function flushAll(): Promise<void> {
  void flush();
  return Promise.all(Array.from(sending)).then(() => undefined);
}

function getSessionToken(): string | null {
  return state?.token ?? null;
}

// Expose on window so the main widget bundle (which doesn't import rrweb)
// can drive it. Type-narrowed via `__crumbRecord__` so consumers don't have
// to deal with `unknown`. buffer and flush are newer than the rest: a widget
// talking to a cached older recorder finds them missing and records only
// after consent, as before.
declare global {
  interface Window {
    __crumbRecord__?: {
      buffer?: (opts: BufferOpts) => void;
      start: (opts: StartOpts) => void;
      stop: () => void;
      flush?: () => Promise<void>;
      getSessionToken: () => string | null;
    };
  }
}

window.__crumbRecord__ = { buffer, start, stop, flush: flushAll, getSessionToken };
