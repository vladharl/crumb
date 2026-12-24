import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { and, eq, sql } from "drizzle-orm";
import { db, attachments, items, replies, signals, workspaces } from "@crumb/db";
import { sign } from "@/lib/jwt";
import { POST as itemsPost } from "@/app/api/v1/items/route";
import { POST as reactionsPost } from "@/app/api/v1/reactions/route";
import { putBytes, newStorageKey } from "@/lib/storage";
import { titleFromTranscript } from "@/lib/voice-ticket";
import { byteRange } from "@/lib/byte-range";

// One-tap reactions land in Signals; voice notes are requests with audio,
// transcribed (Cloud, AI on) into the first message and the title.

vi.mock("@/lib/webhooks", () => ({ emitEvent: async () => undefined }));
vi.mock("@/lib/notify/chat", () => ({ notifyWorkspaceChannel: async () => undefined }));
vi.mock("@/lib/vendor-notify", () => ({ notifyNewSubmission: async () => undefined }));
vi.mock("@/lib/ai/cluster", () => ({ clusterConfigured: () => false }));
vi.mock("@/lib/ai/triage", () => ({ triageConfigured: () => false, suggestTriage: async () => null, TRIAGE_MODEL: "test" }));
vi.mock("@/lib/ai/embeddings", () => ({ EMBEDDINGS_MODEL: "t", EMBEDDINGS_DIM: 1024, embeddingsConfigured: () => false, embedText: async () => [] }));

describe("voice note helpers", () => {
  it("makes a title from the first sentence, cut at a word", () => {
    expect(titleFromTranscript("The tip screen freezes. It happened twice.")).toBe("The tip screen freezes.");
    expect(titleFromTranscript("ok. the reader keeps dropping")).toBe("ok. the reader keeps dropping");
    const long = titleFromTranscript("When the card reader loses wifi in the middle of a payment the whole tip screen locks up and we have to restart");
    expect(long.length).toBeLessThanOrEqual(81);
    expect(long.endsWith("…")).toBe(true);
  });

  it("reads one byte range for audio", () => {
    expect(byteRange("bytes=0-1", 10)).toEqual({ start: 0, end: 1 });
    expect(byteRange("bytes=4-", 10)).toEqual({ start: 4, end: 9 });
    expect(byteRange("bytes=-3", 10)).toEqual({ start: 7, end: 9 });
    expect(byteRange("bytes=0-99", 10)).toEqual({ start: 0, end: 9 });
    expect(byteRange("bytes=20-30", 10)).toBeNull();
    expect(byteRange("bytes=0-1,4-5", 10)).toBeNull();
    expect(byteRange(null, 10)).toBeNull();
  });
});

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("reactions and voice notes", () => {
  let ws: { id: string; slug: string; secret: string } | null = null;
  let server: Server;
  const heard: Array<{ type: string; size: number }> = [];

  beforeAll(async () => {
    vi.stubEnv("CRUMB_TIER", "cloud");
    // A stand-in speech-to-text server (OpenAI-compatible shape).
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", c => chunks.push(c));
      req.on("end", () => {
        heard.push({ type: String(req.headers["content-type"]), size: Buffer.concat(chunks).length });
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ text: " The tip screen freezes when the reader drops wifi.  My card is 4111 1111 1111 1111 if that helps. " }));
      });
    });
    await new Promise<void>(r => server.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as { port: number }).port;
    vi.stubEnv("CRUMB_TRANSCRIBE_URL", `http://127.0.0.1:${port}/v1`);
    [ws] = await db.insert(workspaces)
      .values({ slug: `voice-${randomUUID().slice(0, 8)}`, name: "Voice test", planId: "team", subscriptionStatus: "active" })
      .returning({ id: workspaces.id, slug: workspaces.slug, secret: workspaces.signingSecret });
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    server?.close();
    if (!ws) return;
    await db.delete(signals).where(eq(signals.workspaceId, ws.id));
    await db.delete(items).where(eq(items.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  });

  const auth = (sub: string) =>
    `Bearer ${sign({ iss: ws!.slug, sub, name: "Rae Kim", account_name: "Plateful", exp: Math.floor(Date.now() / 1000) + 300 }, ws!.secret)}`;
  const post = (handler: (r: Request) => Promise<Response>, path: string, sub: string, body: unknown) =>
    handler(new Request(`http://localhost${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: auth(sub) },
      body: JSON.stringify(body),
    }));

  it("stores a tap as a reaction signal, once per client_ref", async () => {
    const ref = randomUUID();
    const body = { target: "Checkout", reaction: "down", client_ref: ref, context: { platform: "ios", os: "iOS 26.1", app_version: "4.2.1", locale: "en-US" } };
    const a = await post(reactionsPost, "/api/v1/reactions", "rae@plateful.test", body);
    expect(a.status).toBe(201);
    const b = await post(reactionsPost, "/api/v1/reactions", "rae@plateful.test", body);
    expect(b.status).toBe(200);
    expect((await b.json()).duplicate).toBe(true);
    const rows = await db.select().from(signals).where(and(eq(signals.workspaceId, ws!.id), eq(signals.kind, "reaction")));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      title: "Checkout", body: "Thumbs down", sentiment: -1, sentimentSource: "human", platform: "ios",
      osVersion: "iOS 26.1", appVersion: "4.2.1", lang: "en", author: "Rae Kim",
    });
    // A bare tap has nothing for the AI to read.
    expect(rows[0]!.embeddedAt).not.toBeNull();
    expect(rows[0]!.accountId).not.toBeNull();

    const c = await post(reactionsPost, "/api/v1/reactions", "rae@plateful.test", { target: "Menu", reaction: "up", comment: "Love the new photos" });
    expect(c.status).toBe(201);
    const [withWords] = await db.select().from(signals).where(and(eq(signals.workspaceId, ws!.id), eq(signals.title, "Menu")));
    expect(withWords).toMatchObject({ body: "Love the new photos", sentiment: 1 });
    expect(withWords!.embeddedAt).toBeNull();

    const bad = await post(reactionsPost, "/api/v1/reactions", "rae@plateful.test", { target: "", reaction: "meh" });
    expect(bad.status).toBe(400);
  });

  it("files a voice note, transcribes it, and redacts the transcript", async () => {
    // The audio, uploaded by the customer (what /api/v1/uploads does).
    const first = await post(itemsPost, "/api/v1/items", "rae@plateful.test", { type: "bug", title: "warm-up" });
    expect(first.status).toBe(201);
    const [warm] = await db.select({ submitterId: items.submitterId }).from(items).where(eq(items.workspaceId, ws!.id)).limit(1);
    const key = newStorageKey("voice-note.m4a");
    await putBytes({ key, bytes: Buffer.from("fake-m4a-bytes"), contentType: "audio/mp4" });
    const [att] = await db.insert(attachments).values({
      filename: "voice-note.m4a", contentType: "audio/mp4", sizeBytes: 14, storageKey: key, uploadedByAccountUserId: warm!.submitterId,
    }).returning({ id: attachments.id });

    const noAudio = await post(itemsPost, "/api/v1/items", "rae@plateful.test", { type: "bug", title: "Voice note", voice: true });
    expect(noAudio.status).toBe(400);

    const res = await post(itemsPost, "/api/v1/items", "rae@plateful.test", { type: "bug", title: "Voice note", voice: true, attachment_ids: [att!.id] });
    expect(res.status).toBe(201);
    const { id } = await res.json();
    await vi.waitFor(async () => {
      const [it] = await db.select({ title: items.title }).from(items).where(eq(items.id, id));
      expect(it!.title).not.toBe("Voice note");
    }, { timeout: 5_000 });
    const [it] = await db.select().from(items).where(eq(items.id, id));
    expect(it!.title).toBe("The tip screen freezes when the reader drops wifi.");
    expect(it!.body).toContain("The tip screen freezes");
    expect(it!.body).not.toContain("4111 1111 1111 1111");
    expect(it!.context).toMatchObject({ voice: "transcribed" });
    const [msg] = await db.select({ body: replies.body }).from(replies).where(eq(replies.itemId, id));
    expect(msg!.body).toBe(it!.body);
    expect(heard.at(-1)!.type).toMatch(/^multipart\/form-data/);
  });
});
