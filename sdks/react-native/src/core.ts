// Crumb mobile SDK core: an offline queue in front of the public items API.
// No React Native imports here, so it runs (and is tested) in any JS runtime.
// The Android (Kotlin) and iOS (Swift) SDKs follow the same rules:
//   - submit() saves first, then sends. Nothing is lost when the app is offline.
//   - Every queued report carries a client_ref. Crumb answers a resend of the
//     same ref with the first item, so a retry never makes a duplicate.
//   - 2xx: done. 401: ask the app for a fresh token once, then wait.
//     408, 429, 5xx and network errors: wait (5 s doubling, at most 30 min).
//     Any other 4xx: the report can never be accepted, so drop it.
//   - At most 100 reports wait; the oldest goes first. A report older than
//     30 days is dropped.

export type FeedbackType = "bug" | "idea" | "question";

export type Storage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
};

export type Identity =
  // Recommended: your backend signs a widget token (HS256, workspace secret).
  // Called again when Crumb says the token expired.
  // `user` is your own id for the person. On a phone that people share, it keeps
  // a report written offline with whoever wrote it.
  | { token: () => Promise<string> | string; user?: string }
  // Self-host only (Crumb Cloud refuses it): trust the app for the email.
  | { email: string; name?: string; company?: string };

export type DeviceContext = {
  platform?: "ios" | "android";
  os?: string; // "iOS 26.1", "Android 16"
  device?: string; // "iPhone 16 Pro", "Pixel 9"
  appVersion?: string;
  channel?: "beta" | "production";
  locale?: string;
};

export type CrumbOptions = {
  baseUrl: string; // https://crumb-app.example.com
  workspace?: string; // slug; needed for email identity only
  storage: Storage;
  context?: DeviceContext;
  fetch?: typeof fetch;
  now?: () => number;
  onSent?: (r: { ref: string; shortId: string }) => void;
  onDropped?: (r: { ref: string; error: string }) => void;
  readFile?: (uri: string, mime: string) => Promise<FilePart>;
};

export type Queued = {
  ref: string;
  // report (default, older queues have none) | reaction | voice
  kind?: "report" | "reaction" | "voice";
  type?: FeedbackType; // a voice note can have none: Crumb reads it from the recording
  title: string;
  body?: string;
  writtenAt: string;
  tries: number;
  nextAt: number; // epoch ms
  // reaction
  target?: string;
  reaction?: "up" | "down";
  // voice: the recording on the device, then its Crumb upload id once sent
  // (a retry after the upload only files the request).
  fileUri?: string;
  mime?: string;
  attachmentId?: string;
  // Screenshots and photos, uploaded one by one the same way.
  files?: QueuedFile[];
  // Who wrote it (Identity.user, or the token's `sub`), when known.
  owner?: string;
};

export type FileInput = { uri: string; mime?: string; name?: string };
export type QueuedFile = FileInput & { attachmentId?: string };

// What upload() sends for a file. React Native's fetch reads { uri, name, type }
// from FormData; other runtimes can pass readFile to supply a Blob.
export type FilePart = Blob | { uri: string; name: string; type: string };

export type MyRequest = {
  shortId: string;
  title: string;
  status: string;
  turn: string | null;
  updatedAt: string;
  type?: FeedbackType;
  merged?: boolean;
  lastTeamReplyAt?: string | null;
  // Your team answered since the customer last opened it on this phone.
  unread?: boolean;
};

export type ThreadFile = { id: string; name: string; mime: string; size: number; url: string };
export type ThreadMessage = { id: string; fromTeam: boolean; author: string; body: string; createdAt: string; files: ThreadFile[] };
export type Thread = {
  shortId: string;
  title: string;
  type: FeedbackType;
  status: string;
  statusReason: string | null;
  merged: boolean;
  team: string;
  messages: ThreadMessage[];
};
// voice: this workspace turns recordings into text (voiceDraft).
export type Profile = { team: string; accent: string | null; voice: boolean };
// What Crumb heard in a recording, for the customer to check. type is null when it couldn't tell.
export type VoiceDraft = { type: FeedbackType | null; title: string; body: string };

// What became of a report. code: why Crumb refused it.
export type SubmitState = { is: "sent" | "waiting" } | { is: "refused"; code: string };

// `code` is Crumb's error code ("submitter_blocked"), or "offline", or "http_500".
export class CrumbError extends Error {
  constructor(public code: string, public status = 0) {
    super(`Crumb: ${code}`);
    this.name = "CrumbError";
  }
}

const KEY = "crumb.queue.v1";
const SEEN = "crumb.seen.v1";
const PROFILE = "crumb.profile.v1";
export const MAX_FILES = 5;
export const MAX_QUEUE = 100;
export const MAX_AGE_MS = 30 * 24 * 3600_000;
const NEWS_MS = 14 * 24 * 3600_000;
const BASE_WAIT = 5_000;
const MAX_WAIT = 30 * 60_000;
export const MAX_VOICE_MS = 120_000;

export function backoff(tries: number): number {
  return Math.min(BASE_WAIT * 2 ** Math.max(0, tries - 1), MAX_WAIT);
}

export function newRef(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  let s = "";
  for (let i = 0; i < 32; i++) s += Math.floor(Math.random() * 16).toString(16);
  return s;
}

// The `sub` of a widget token, read without checking it (Crumb checks it).
export function tokenSubject(jwt: string): string | undefined {
  try {
    const b64 = (jwt.split(".")[1] ?? "").replace(/-/g, "+").replace(/_/g, "/");
    const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let bits = 0, n = 0, pct = "";
    for (const ch of b64.replace(/=+$/, "")) {
      const v = abc.indexOf(ch);
      if (v < 0) return undefined;
      bits = (bits << 6) | v; n += 6;
      if (n >= 8) { n -= 8; pct += `%${((bits >> n) & 255).toString(16).padStart(2, "0")}`; bits &= (1 << n) - 1; }
    }
    const sub = (JSON.parse(decodeURIComponent(pct)) as { sub?: unknown }).sub;
    return typeof sub === "string" ? sub : undefined;
  } catch {
    return undefined;
  }
}

const ext = (mime: string) => (mime.split("/")[1] ?? "m4a").replace("mp4", "m4a").replace("mpeg", "mp3").replace("x-", "");
const files = (f?: FileInput[]): QueuedFile[] | undefined => (f?.length ? f.slice(0, MAX_FILES).map(x => ({ ...x })) : undefined);

type Outcome = "sent" | "retry" | "drop" | "auth" | "skip";

export class Crumb {
  private opts: CrumbOptions;
  private identity: Identity | null = null;
  private token: string | null = null;
  private queue: Queued[] | null = null;
  private owner: string | undefined;
  private listeners = new Set<() => void>();
  private refused = new Map<string, string>(); // this run of the app
  private flushing: Promise<unknown> | null = null;
  private fetcher: typeof fetch;
  private now: () => number;

  constructor(opts: CrumbOptions) {
    this.opts = { ...opts, baseUrl: opts.baseUrl.replace(/\/+$/, "") };
    this.fetcher = opts.fetch ?? ((url, init) => fetch(url, init));
    this.now = opts.now ?? Date.now;
  }

  identify(identity: Identity | null): void {
    this.identity = identity;
    this.token = null;
    this.owner = !identity ? undefined : "email" in identity ? identity.email : identity.user;
    this.changed();
  }

  // Called when the queue, the identity or a read mark changes. Returns the undo.
  subscribe(f: () => void): () => void {
    this.listeners.add(f);
    return () => { this.listeners.delete(f); };
  }

  private changed(): void {
    for (const f of [...this.listeners]) f();
  }

  setContext(ctx: DeviceContext): void {
    this.opts.context = { ...this.opts.context, ...ctx };
  }

  // Saves the report, then tries to send everything waiting. Resolves with the
  // report's ref once it is saved, whether or not the network is up.
  async submit(input: { type: FeedbackType; title: string; body?: string; files?: FileInput[] }): Promise<{ ref: string }> {
    const title = input.title.trim();
    if (!title) throw new Error("Crumb: title is empty");
    return this.enqueue({ kind: "report", type: input.type, title: title.slice(0, 300), body: input.body?.slice(0, 20_000), files: files(input.files) });
  }

  // One tap: a thumbs up or down on a screen or feature, with an optional few
  // words. Lands in Crumb's Signals. Queued like a report.
  async react(target: string, reaction: "up" | "down", comment?: string): Promise<{ ref: string }> {
    const t = target.trim();
    if (!t) throw new Error("Crumb: target is empty");
    return this.enqueue({ kind: "reaction", type: "idea", title: t.slice(0, 80), target: t.slice(0, 80), reaction, body: comment?.trim().slice(0, 2_000) || undefined });
  }

  // A recorded voice note (m4a, aac, mp3, ogg, webm or wav), filed as a request.
  // Crumb transcribes it when it can. Keep the file until onSent fires.
  // Leave `type` out and Crumb reads it from the recording.
  async submitVoice(input: { fileUri: string; mime?: string; type?: FeedbackType; title?: string; body?: string; files?: FileInput[] }): Promise<{ ref: string }> {
    return this.enqueue({
      kind: "voice", type: input.type, body: input.body?.trim().slice(0, 20_000) || undefined, files: files(input.files), title: (input.title?.trim() || "Voice note").slice(0, 300),
      fileUri: input.fileUri, mime: input.mime ?? "audio/mp4",
    });
  }

  private async enqueue(fields: Omit<Queued, "ref" | "writtenAt" | "tries" | "nextAt" | "owner">): Promise<{ ref: string }> {
    const q = await this.load();
    const item: Queued = { ...fields, ref: newRef(), writtenAt: new Date(this.now()).toISOString(), tries: 0, nextAt: 0, owner: this.owner };
    q.push(item);
    while (q.length > MAX_QUEUE) {
      const old = q.shift()!;
      this.opts.onDropped?.({ ref: old.ref, error: "queue_full" });
    }
    await this.save();
    void this.flush().catch(() => undefined);
    return { ref: item.ref };
  }

  async pending(): Promise<number> {
    return (await this.load()).length;
  }

  // Requests still on this phone, newest first, for a "waiting to send" list.
  async waiting(): Promise<Array<{ ref: string; title: string; writtenAt: string }>> {
    return (await this.load())
      .filter(i => i.kind !== "reaction" && this.mine(i))
      .map(i => ({ ref: i.ref, title: i.title, writtenAt: i.writtenAt }))
      .reverse();
  }

  // Still waiting, sent, or refused. Ask after flush() to know how a submit() went.
  async state(ref: string): Promise<SubmitState> {
    const code = this.refused.get(ref);
    if (code) return { is: "refused", code };
    return { is: (await this.load()).some(i => i.ref === ref) ? "waiting" : "sent" };
  }

  private mine(item: Queued): boolean {
    return !item.owner || !this.owner || item.owner === this.owner;
  }

  // Sends what is due. Safe to call often: app start, back to foreground,
  // network back. Calls run one after another, never two at once.
  flush(opts: { force?: boolean } = {}): Promise<{ sent: number; left: number }> {
    const run = (this.flushing ?? Promise.resolve()).catch(() => undefined).then(() => this.runFlush(!!opts.force));
    this.flushing = run;
    return run;
  }

  private async runFlush(force: boolean): Promise<{ sent: number; left: number }> {
    const q = await this.load();
    let sent = 0;
    const now = this.now();
    for (const item of [...q]) {
      if (now - Date.parse(item.writtenAt) > MAX_AGE_MS) {
        this.remove(item.ref);
        this.opts.onDropped?.({ ref: item.ref, error: "too_old" });
        continue;
      }
      if (!force && item.nextAt > now) continue;
      if (!this.identity) break;
      if (!this.mine(item)) continue; // someone else's, until they sign in again
      let out = await this.send(item);
      if (out === "auth" && "token" in this.identity) {
        this.token = null;
        out = await this.send(item);
      }
      if (out === "sent") { sent++; continue; }
      if (out === "drop" || out === "skip") continue;
      // retry / auth: wait, and stop this round (the network or the token is
      // the problem, not this one report).
      item.tries += 1;
      item.nextAt = this.now() + backoff(item.tries);
      break;
    }
    await this.save();
    return { sent, left: q.length };
  }

  private async send(item: Queued): Promise<Outcome> {
    let headers: Record<string, string>;
    let who: Record<string, string> = {};
    try {
      ({ headers, who } = await this.auth());
    } catch {
      return "auth";
    }
    if (!this.mine(item)) return "skip"; // the token just told us who this is
    const c = this.opts.context ?? {};
    const context = {
      platform: c.platform, os: c.os, device: c.device, app_version: c.appVersion,
      channel: c.channel, locale: c.locale, written_at: item.writtenAt,
    };
    const ids: string[] = [];
    if (item.kind === "voice") {
      if (!item.attachmentId) {
        const mime = item.mime ?? "audio/mp4";
        const up = await this.upload({ uri: item.fileUri ?? "", mime, name: `voice-note.${ext(mime)}` }, headers, who);
        if ("out" in up) return up.out === "drop" ? this.drop(item, up.error) : up.out;
        item.attachmentId = up.id;
        await this.save();
      }
      ids.push(item.attachmentId);
    }
    for (const f of [...(item.files ?? [])]) {
      if (!f.attachmentId) {
        const up = await this.upload(f, headers, who);
        if ("out" in up) {
          if (up.out !== "drop") return up.out;
          // A picture that is gone or refused must not cost the customer their words.
          item.files = item.files!.filter(x => x !== f);
          continue;
        }
        f.attachmentId = up.id;
        await this.save();
      }
      ids.push(f.attachmentId);
    }
    const [path, body] = item.kind === "reaction"
      ? ["/api/v1/reactions", { ...who, target: item.target, reaction: item.reaction, comment: item.body, client_ref: item.ref, context }]
      : ["/api/v1/items", {
        ...who, type: item.type, title: item.title, body: item.body, client_ref: item.ref, context,
        ...(item.kind === "voice" ? { voice: true } : {}),
        ...(ids.length ? { attachment_ids: ids } : {}),
      }];
    let res: Response;
    try {
      res = await this.fetcher(`${this.opts.baseUrl}${path}`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch {
      return "retry";
    }
    if (res.ok) {
      const j = (await res.json().catch(() => ({}))) as { short_id?: string; id?: string };
      this.remove(item.ref);
      // Reactions answer with a signal id and no short id.
      this.opts.onSent?.({ ref: item.ref, shortId: j.short_id ?? "" });
      return "sent";
    }
    if (res.status === 401) return "auth";
    if (res.status === 408 || res.status === 429 || res.status >= 500) return "retry";
    const j = (await res.json().catch(() => ({}))) as { error?: string };
    // An older self-hosted Crumb wants a type on a voice note too.
    if (item.kind === "voice" && !item.type && res.status === 400) {
      item.type = "idea";
      return this.send(item);
    }
    return this.drop(item, j.error ?? `http_${res.status}`);
  }

  private drop(item: Queued, error: string): Outcome {
    this.refused.set(item.ref, error);
    this.remove(item.ref);
    this.opts.onDropped?.({ ref: item.ref, error });
    return "drop";
  }

  // One file. Its id is saved on the queued item, so a retry after this point
  // does not upload it again.
  private async upload(f: FileInput, headers: Record<string, string>, who: Record<string, string>): Promise<{ id: string } | { out: Outcome; error: string }> {
    let form: FormData;
    try { form = await this.form(f, who); } catch { return { out: "drop", error: "file_unreadable" }; }
    let res: Response;
    try {
      res = await this.fetcher(`${this.opts.baseUrl}/api/v1/uploads`, { method: "POST", headers, body: form });
    } catch {
      return { out: "retry", error: "offline" };
    }
    const j = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
    if (res.ok) return j.id ? { id: j.id } : { out: "retry", error: "no_id" };
    if (res.status === 401) return { out: "auth", error: "unauthorized" };
    if (res.status === 408 || res.status === 429 || res.status >= 500) return { out: "retry", error: `http_${res.status}` };
    return { out: "drop", error: j.error ?? `http_${res.status}` };
  }

  private async auth(): Promise<{ headers: Record<string, string>; who: Record<string, string> }> {
    const id = this.identity;
    if (!id) throw new Error("Crumb: call identify() first");
    if ("token" in id) {
      if (!this.token) {
        const t = await id.token();
        if (this.identity !== id) throw new Error("Crumb: identity changed");
        this.token = t;
        this.owner ??= tokenSubject(t);
      }
      return { headers: { Authorization: `Bearer ${this.token}` }, who: {} };
    }
    const who: Record<string, string> = { account_user_email: id.email };
    if (this.opts.workspace) who.workspace_slug = this.opts.workspace;
    if (id.name) who.account_user_name = id.name;
    if (id.company) who.account_name = id.company;
    return { headers: {}, who };
  }

  // One call as the customer: a fresh token once on 401, a CrumbError otherwise.
  private async call<T>(path: string, body?: Record<string, unknown>, method = "POST"): Promise<T> {
    for (let again = false; ; again = true) {
      let auth: Awaited<ReturnType<Crumb["auth"]>>;
      try { auth = await this.auth(); } catch { throw new CrumbError(this.identity ? "token_unavailable" : "not_identified"); }
      const { headers, who } = auth;
      let url = `${this.opts.baseUrl}${path}`;
      let init: RequestInit = { headers };
      if (body) {
        init = { method, headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ ...who, ...body }) };
      } else {
        const qs = [
          who.workspace_slug && `workspace=${encodeURIComponent(who.workspace_slug)}`,
          who.account_user_email && `email=${encodeURIComponent(who.account_user_email)}`,
        ].filter(Boolean).join("&");
        if (qs) url += `?${qs}`;
      }
      let res: Response;
      try { res = await this.fetcher(url, init); } catch { throw new CrumbError("offline"); }
      if (res.status === 401 && !again && this.identity && "token" in this.identity) { this.token = null; continue; }
      const j = (await res.json().catch(() => ({}))) as T & { error?: string };
      if (!res.ok) throw new CrumbError(j.error ?? `http_${res.status}`, res.status);
      return j;
    }
  }

  // Your workspace's name and color, for the ready-made screens.
  async profile(): Promise<Profile> {
    const j = await this.call<{ workspace?: { name?: string; accent?: string | null; voice?: boolean } }>("/api/v1/me");
    const p = { team: j.workspace?.name ?? "", accent: j.workspace?.accent ?? null, voice: !!j.workspace?.voice };
    await this.opts.storage.setItem(PROFILE, JSON.stringify(p));
    return p;
  }

  // The profile from last time, so the screens don't change color as they open.
  async lastProfile(): Promise<Profile | null> {
    try { return JSON.parse((await this.opts.storage.getItem(PROFILE)) ?? "null") as Profile | null; } catch { return null; }
  }

  // The customer's own requests, newest first, with whose turn it is.
  async myRequests(): Promise<MyRequest[]> {
    const j = await this.call<{ items?: Array<{
      short_id: string; title: string; status: string; turn?: string | null; updated_at: string; type?: FeedbackType; merged?: boolean; last_vendor_reply_at?: string | null;
    }> }>("/api/v1/items");
    const seen = await this.seen();
    // A reply from long before the customer first opened it here is not news.
    const news = new Date(this.now() - NEWS_MS).toISOString();
    return (j.items ?? []).map(i => ({
      shortId: i.short_id, title: i.title, status: i.status, turn: i.turn ?? null, updatedAt: i.updated_at,
      type: i.type, merged: !!i.merged, lastTeamReplyAt: i.last_vendor_reply_at ?? null,
      unread: !!i.last_vendor_reply_at && i.last_vendor_reply_at > (seen[i.short_id] ?? news),
    }));
  }

  // One request with its messages. Opening it marks your team's replies as read.
  async thread(shortId: string): Promise<Thread> {
    const j = await this.call<{
      item: { short_id: string; title: string; type: FeedbackType; status: string; status_reason?: string | null; merged?: boolean };
      workspace?: { name?: string };
      messages?: Array<{ id: string; kind: string; author_name: string; body: string; created_at: string; attachments?: Array<{ id: string; filename: string; content_type: string; size_bytes: number; url: string }> }>;
    }>(`/api/v1/items/${encodeURIComponent(shortId)}`);
    const messages = (j.messages ?? []).map(m => ({
      id: m.id, fromTeam: m.kind === "vendor", author: m.author_name, body: m.body, createdAt: m.created_at,
      files: (m.attachments ?? []).map(a => ({ id: a.id, name: a.filename, mime: a.content_type, size: a.size_bytes, url: a.url })),
    }));
    const last = messages.filter(m => m.fromTeam).pop();
    if (last) {
      const seen = await this.seen();
      if (last.createdAt > (seen[shortId] ?? "")) {
        seen[shortId] = last.createdAt;
        await this.opts.storage.setItem(SEEN, JSON.stringify(seen));
        this.changed();
      }
    }
    return {
      shortId: j.item.short_id, title: j.item.title, type: j.item.type, status: j.item.status,
      statusReason: j.item.status_reason ?? null, merged: !!j.item.merged, team: j.workspace?.name ?? "", messages,
    };
  }

  // Answers on a request. Sent at once, not queued: on an error, keep the
  // customer's text and let them try again.
  async reply(shortId: string, body: string, attach: FileInput[] = []): Promise<void> {
    const ids: string[] = [];
    for (const f of files(attach) ?? []) {
      let up = await this.uploadNow(f);
      if ("out" in up && up.out === "auth") { this.token = null; up = await this.uploadNow(f); }
      if ("out" in up) throw new CrumbError(up.error);
      ids.push(up.id);
    }
    await this.call(`/api/v1/items/${encodeURIComponent(shortId)}`, { body: body.trim().slice(0, 20_000), ...(ids.length ? { attachment_ids: ids } : {}) });
  }

  // Turns a recording into a filled-in form for the customer to check. Crumb
  // stores nothing. It can take over a minute; pass a signal to cancel. When
  // it fails, send the recording with submitVoice() instead.
  async voiceDraft(input: { fileUri: string; mime?: string; signal?: AbortSignal }): Promise<VoiceDraft> {
    const mime = input.mime ?? "audio/mp4";
    for (let again = false; ; again = true) {
      let auth: Awaited<ReturnType<Crumb["auth"]>>;
      try { auth = await this.auth(); } catch { throw new CrumbError(this.identity ? "token_unavailable" : "not_identified"); }
      let form: FormData;
      try { form = await this.form({ uri: input.fileUri, mime, name: `voice-note.${ext(mime)}` }, auth.who); } catch { throw new CrumbError("file_unreadable"); }
      let res: Response;
      try {
        res = await this.fetcher(`${this.opts.baseUrl}/api/v1/voice-drafts`, { method: "POST", headers: auth.headers, body: form, signal: input.signal });
      } catch { throw new CrumbError(input.signal?.aborted ? "cancelled" : "offline"); }
      if (res.status === 401 && !again && this.identity && "token" in this.identity) { this.token = null; continue; }
      const j = (await res.json().catch(() => ({}))) as Partial<VoiceDraft> & { error?: string };
      if (!res.ok) throw new CrumbError(j.error ?? `http_${res.status}`, res.status);
      return { type: j.type ?? null, title: j.title ?? "", body: j.body ?? "" };
    }
  }

  // Push notifications when your team replies. token: this phone's Firebase
  // Cloud Messaging token. Call it after identify(), at each start and when
  // Firebase hands out a new token.
  async registerPush(token: string, platform = this.opts.context?.platform): Promise<void> {
    if (!platform) throw new Error("Crumb: pass the platform, ios or android");
    await this.call("/api/v1/devices", { token, platform, locale: this.opts.context?.locale?.slice(0, 16) });
  }

  // Call it at sign-out, before identify(null).
  async unregisterPush(token: string): Promise<void> {
    await this.call("/api/v1/devices", { token }, "DELETE");
  }

  private async form(f: FileInput, who: Record<string, string>): Promise<FormData> {
    const mime = f.mime ?? "image/jpeg";
    const name = f.name ?? `screenshot.${mime === "image/png" ? "png" : "jpg"}`;
    const part: FilePart = this.opts.readFile ? await this.opts.readFile(f.uri, mime) : { uri: f.uri, name, type: mime };
    const form = new FormData();
    for (const [k, v] of Object.entries(who)) form.append(k, v);
    form.append("file", part as Blob, name);
    return form;
  }

  private async uploadNow(f: FileInput) {
    let auth;
    try { auth = await this.auth(); } catch { throw new CrumbError("token_unavailable"); }
    return this.upload(f, auth.headers, auth.who);
  }

  // Requests your team answered since the customer last opened them here.
  async unreadCount(): Promise<number> {
    return (await this.myRequests()).filter(r => r.unread).length;
  }

  private async seen(): Promise<Record<string, string>> {
    try {
      const v = JSON.parse((await this.opts.storage.getItem(SEEN)) ?? "{}") as unknown;
      return v && typeof v === "object" ? (v as Record<string, string>) : {};
    } catch {
      return {};
    }
  }

  private async load(): Promise<Queued[]> {
    if (this.queue) return this.queue;
    let q: Queued[] = [];
    try {
      const raw = await this.opts.storage.getItem(KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) q = parsed.filter(x => x && typeof x.ref === "string" && typeof x.title === "string");
    } catch { /* unreadable: start empty */ }
    // load() can race with itself on first use; keep whichever landed first.
    if (!this.queue) this.queue = q;
    return this.queue;
  }

  private remove(ref: string): void {
    if (!this.queue) return;
    const i = this.queue.findIndex(x => x.ref === ref);
    if (i >= 0) this.queue.splice(i, 1);
  }

  private async save(): Promise<void> {
    await this.opts.storage.setItem(KEY, JSON.stringify(this.queue ?? []));
    this.changed();
  }
}

// A Storage kept in memory: for tests, or apps that accept losing the queue
// when the process dies.
export function memoryStorage(): Storage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    async getItem(k) { return data.get(k) ?? null; },
    async setItem(k, v) { data.set(k, v); },
  };
}
