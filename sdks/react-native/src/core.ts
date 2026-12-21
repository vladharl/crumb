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
  | { token: () => Promise<string> | string }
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
  type: FeedbackType;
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
};

// What upload() sends for a file. React Native's fetch reads { uri, name, type }
// from FormData; other runtimes can pass readFile to supply a Blob.
export type FilePart = Blob | { uri: string; name: string; type: string };

export type MyRequest = { shortId: string; title: string; status: string; turn: string | null; updatedAt: string };

const KEY = "crumb.queue.v1";
export const MAX_QUEUE = 100;
export const MAX_AGE_MS = 30 * 24 * 3600_000;
const BASE_WAIT = 5_000;
const MAX_WAIT = 30 * 60_000;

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

type Outcome = "sent" | "retry" | "drop" | "auth";

export class Crumb {
  private opts: CrumbOptions;
  private identity: Identity | null = null;
  private token: string | null = null;
  private queue: Queued[] | null = null;
  private flushing: Promise<unknown> | null = null;
  private fetcher: typeof fetch;
  private now: () => number;

  constructor(opts: CrumbOptions) {
    this.opts = { ...opts, baseUrl: opts.baseUrl.replace(/\/+$/, "") };
    this.fetcher = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  identify(identity: Identity | null): void {
    this.identity = identity;
    this.token = null;
  }

  setContext(ctx: DeviceContext): void {
    this.opts.context = { ...this.opts.context, ...ctx };
  }

  // Saves the report, then tries to send everything waiting. Resolves with the
  // report's ref once it is saved, whether or not the network is up.
  async submit(input: { type: FeedbackType; title: string; body?: string }): Promise<{ ref: string }> {
    const title = input.title.trim();
    if (!title) throw new Error("Crumb: title is empty");
    return this.enqueue({ kind: "report", type: input.type, title: title.slice(0, 300), body: input.body?.slice(0, 20_000) });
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
  async submitVoice(input: { fileUri: string; mime?: string; type?: FeedbackType; title?: string }): Promise<{ ref: string }> {
    return this.enqueue({
      kind: "voice", type: input.type ?? "idea", title: (input.title?.trim() || "Voice note").slice(0, 300),
      fileUri: input.fileUri, mime: input.mime ?? "audio/mp4",
    });
  }

  private async enqueue(fields: Omit<Queued, "ref" | "writtenAt" | "tries" | "nextAt">): Promise<{ ref: string }> {
    const q = await this.load();
    const item: Queued = { ...fields, ref: newRef(), writtenAt: new Date(this.now()).toISOString(), tries: 0, nextAt: 0 };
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
      let out = await this.send(item);
      if (out === "auth" && "token" in this.identity) {
        this.token = null;
        out = await this.send(item);
      }
      if (out === "sent") { sent++; continue; }
      if (out === "drop") continue;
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
    const c = this.opts.context ?? {};
    const context = {
      platform: c.platform, os: c.os, device: c.device, app_version: c.appVersion,
      channel: c.channel, locale: c.locale, written_at: item.writtenAt,
    };
    if (item.kind === "voice" && !item.attachmentId) {
      const up = await this.upload(item, headers, who);
      if (up !== "sent") return up;
    }
    const [path, body] = item.kind === "reaction"
      ? ["/api/v1/reactions", { ...who, target: item.target, reaction: item.reaction, comment: item.body, client_ref: item.ref, context }]
      : ["/api/v1/items", {
        ...who, type: item.type, title: item.title, body: item.body, client_ref: item.ref, context,
        ...(item.kind === "voice" ? { voice: true, attachment_ids: [item.attachmentId] } : {}),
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
    this.remove(item.ref);
    this.opts.onDropped?.({ ref: item.ref, error: j.error ?? `http_${res.status}` });
    return "drop";
  }

  // Voice: the audio first. Its id is saved on the queued item, so a retry
  // after this point does not upload it again.
  private async upload(item: Queued, headers: Record<string, string>, who: Record<string, string>): Promise<Outcome> {
    const mime = item.mime ?? "audio/mp4";
    const ext = (mime.split("/")[1] ?? "m4a").replace("mp4", "m4a").replace("mpeg", "mp3").replace("x-", "");
    let part: FilePart;
    try {
      part = this.opts.readFile
        ? await this.opts.readFile(item.fileUri ?? "", mime)
        : { uri: item.fileUri ?? "", name: `voice-note.${ext}`, type: mime };
    } catch {
      this.remove(item.ref);
      this.opts.onDropped?.({ ref: item.ref, error: "file_unreadable" });
      return "drop";
    }
    const form = new FormData();
    for (const [k, v] of Object.entries(who)) form.append(k, v);
    form.append("file", part as Blob, `voice-note.${ext}`);
    let res: Response;
    try {
      res = await this.fetcher(`${this.opts.baseUrl}/api/v1/uploads`, { method: "POST", headers, body: form });
    } catch {
      return "retry";
    }
    if (res.ok) {
      const j = (await res.json().catch(() => ({}))) as { id?: string };
      if (!j.id) return "retry";
      item.attachmentId = j.id;
      await this.save();
      return "sent";
    }
    if (res.status === 401) return "auth";
    if (res.status === 408 || res.status === 429 || res.status >= 500) return "retry";
    const j = (await res.json().catch(() => ({}))) as { error?: string };
    this.remove(item.ref);
    this.opts.onDropped?.({ ref: item.ref, error: j.error ?? `http_${res.status}` });
    return "drop";
  }

  private async auth(): Promise<{ headers: Record<string, string>; who: Record<string, string> }> {
    const id = this.identity;
    if (!id) throw new Error("Crumb: call identify() first");
    if ("token" in id) {
      if (!this.token) this.token = await id.token();
      return { headers: { Authorization: `Bearer ${this.token}` }, who: {} };
    }
    const who: Record<string, string> = { account_user_email: id.email };
    if (this.opts.workspace) who.workspace_slug = this.opts.workspace;
    if (id.name) who.account_user_name = id.name;
    if (id.company) who.account_name = id.company;
    return { headers: {}, who };
  }

  // The customer's own requests, newest first, with whose turn it is.
  async myRequests(): Promise<MyRequest[]> {
    const { headers, who } = await this.auth();
    const qs = new URLSearchParams();
    if (who.workspace_slug) qs.set("workspace", who.workspace_slug);
    if (who.account_user_email) qs.set("email", who.account_user_email);
    let res = await this.fetcher(`${this.opts.baseUrl}/api/v1/items?${qs}`, { headers });
    if (res.status === 401 && this.identity && "token" in this.identity) {
      this.token = null;
      res = await this.fetcher(`${this.opts.baseUrl}/api/v1/items?${qs}`, { headers: (await this.auth()).headers });
    }
    if (!res.ok) throw new Error(`Crumb: ${res.status}`);
    const j = (await res.json()) as { items: Array<{ short_id: string; title: string; status: string; turn?: string | null; updated_at: string }> };
    return j.items.map(i => ({ shortId: i.short_id, title: i.title, status: i.status, turn: i.turn ?? null, updatedAt: i.updated_at }));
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
