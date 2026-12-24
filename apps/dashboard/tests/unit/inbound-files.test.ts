import { afterAll, describe, expect, it, vi } from "vitest";
import { randomInt, randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { db, accounts, accountUsers, attachments, inboundCaptures, items, phiVault, replies, retentionRules, workspaces } from "@crumb/db";
import { signReplyToken } from "@/lib/reply-token";
import { signInboxToken } from "@/lib/inbound-address";
import { getBytes } from "@/lib/storage";
import { composeItem } from "@/lib/compose";
import { sweepOrphanAttachments } from "@/lib/attachments/sweep";
import { sweepRetention } from "@/lib/privacy/retention";
import { deleteSubject, exportSubject } from "@/lib/privacy/subject";
import { scanFile } from "@/lib/privacy/ocr";
import { readMailFiles, withSkipped } from "@/lib/attachments/inbound";
import { POST as inboundReply } from "@/app/api/v1/inbound/reply/route";
import { POST as inboundEmail } from "@/app/api/v1/inbound/email/route";

// Files on an inbound email are kept, under the upload route's own rules, and
// one that can't be is named under the message instead of vanishing.

vi.mock("@/lib/customer-reply-notify", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/customer-reply-notify")>()),
  notifyVendorsOfCustomerReply: async () => {},
}));
vi.stubEnv("CRUMB_INBOUND_SECRET", "inbound-files");
vi.stubEnv("CRUMB_ENCRYPTION_KEY", "ab".repeat(32));

const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64");
const file = (filename: string, content_type: string, content: string | Buffer, extra = {}) => ({ filename, content_type, content: b64(content), ...extra });

describe("readMailFiles", () => {
  it("keeps what an upload would, and says why it left the rest", () => {
    const r = readMailFiles([
      file("a.png", "image/png; name=a.png", "png"),
      { Name: "b.pdf", ContentType: "application/pdf", Content: b64("pdf") },
      file("C:\\x\\trace.log", "application/octet-stream", "log"),
      file("run.exe", "application/octet-stream", "MZ"),
      file("big.png", "image/png", Buffer.alloc(10 * 1024 * 1024 + 1)),
      { filename: "listed.pdf", content_type: "application/pdf" },
      file("logo.png", "image/png", "tiny", { content_id: "<x>" }),
      file("pasted.png", "image/png", Buffer.alloc(6000, 1), { content_id: "<y>" }),
      null, "x",
    ]);
    expect(r.keep.map(f => [f.filename, f.contentType])).toEqual([
      ["a.png", "image/png"], ["b.pdf", "application/pdf"], ["trace.log", "text/plain"], ["pasted.png", "image/png"],
    ]);
    expect(r.skipped).toEqual(["run.exe (file type not supported)", "big.png (over 10 MB)", "listed.pdf (arrived empty)"]);
    expect(readMailFiles(undefined)).toEqual({ keep: [], skipped: [] });
  });

  it("keeps the note inside the reply limit", () => {
    const s = withSkipped("x".repeat(30_000), ["a.exe (file type not supported)"]);
    expect(s.length).toBeLessThanOrEqual(20_000);
    expect(s.endsWith("Not attached: a.exe (file type not supported)")).toBe(true);
  });
});

it("holds a file whose bytes aren't the text its type claims", async () => {
  expect(await scanFile(Buffer.from([0x89, 0x50, 0, 1]), "text/plain")).toEqual({ action: "hold", reason: "unreadable" });
});

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const created: string[] = [];

async function setup(extra: Partial<typeof workspaces.$inferInsert> = {}) {
  const slug = `inbound-files-${randomUUID().slice(0, 8)}`;
  const [ws] = await db.insert(workspaces).values({ slug, name: "Files", ...extra }).returning();
  created.push(ws!.id);
  const [acct] = await db.insert(accounts).values({ workspaceId: ws!.id, name: "Acme" }).returning();
  const [pat] = await db.insert(accountUsers).values({ workspaceId: ws!.id, accountId: acct!.id, email: "pat@acme.test", name: "Pat", initials: "P" }).returning();
  const seq = randomInt(1_000_000, 2_000_000_000);
  const shortId = `FB-${seq}`;
  const [item] = await db.insert(items).values({ workspaceId: ws!.id, accountId: acct!.id, submitterId: pat!.id, seq, shortId, title: "T", type: "bug" }).returning();
  const post = async (route: typeof inboundReply, path: string, to: string, data: object) => {
    const res = await route(new Request(`http://localhost/api/v1/inbound/${path}`, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer inbound-files" }, body: JSON.stringify({ to, ...data }),
    }));
    return { status: res.status, body: await res.json() };
  };
  return {
    ws: ws!, item: item!, pat: pat!,
    reply: (d: object) => post(inboundReply, "reply", `reply+${shortId}.${signReplyToken(shortId, ws!.signingSecret)}@r.test`, d),
    email: (d: object) => post(inboundEmail, "email", `inbox+${slug}.${signInboxToken(slug)}@r.test`, d),
    filesOf: (captureId: string) => db.select().from(attachments).where(eq(attachments.captureId, captureId)),
  };
}

describe.skipIf(!reachable && !process.env.CI)("files on inbound email", () => {
  afterAll(async () => {
    vi.unstubAllEnvs();
    if (!created.length) return;
    await db.delete(items).where(inArray(items.workspaceId, created));
    await db.delete(workspaces).where(inArray(workspaces.id, created));
  });

  it("puts a reply's files on the thread message, once, even with no words", async () => {
    const t = await setup();
    const mail = { from: "Pat <pat@acme.test>", text: "", message_id: "<f1@x>", attachments: [file("shot.png", "image/png", "bytes"), file("x.exe", "application/x-msdownload", "MZ")] };
    expect((await t.reply(mail)).body).toMatchObject({ accepted: true });
    expect((await t.reply(mail)).body).toMatchObject({ reason: "duplicate" });
    const [r, ...more] = await db.select().from(replies).where(eq(replies.itemId, t.item.id));
    expect(more).toEqual([]);
    expect(r!.body).toBe("Not attached: x.exe (file type not supported)");
    const files = await db.select().from(attachments).where(eq(attachments.replyId, r!.id));
    expect(files).toMatchObject([{ filename: "shot.png", uploadedByAccountUserId: t.pat.id }]);
    expect((await getBytes(files[0]!.storageKey))!.toString()).toBe("bytes");
    expect((await t.reply({ from: "pat@acme.test", text: "" })).status).toBe(400);
  });

  it("keeps a stranger's files on the capture", async () => {
    const t = await setup();
    const { body } = await t.reply({ from: "jo@else.test", text: "me too", attachments: [file("s.png", "image/png", "b")] });
    expect(body.reason).toBe("unknown_sender");
    expect(await t.filesOf(body.captureId)).toHaveLength(1);
  });

  it("carries a capture's files onto the request, past the orphan sweep", async () => {
    const t = await setup();
    const { body } = await t.email({ from: "Pat <pat@acme.test>", subject: "", text: "", attachments: [file("s.png", "image/png", "b")] });
    const [f] = await t.filesOf(body.captureId);
    await db.update(attachments).set({ createdAt: new Date(Date.now() - 86_400_000) }).where(eq(attachments.id, f!.id));
    await sweepOrphanAttachments();
    expect(await t.filesOf(body.captureId)).toHaveLength(1);

    const r = await composeItem({ workspaceId: t.ws.id, accountName: "Acme", submitterEmail: "pat@acme.test", type: "bug", title: "Broken", captureId: body.captureId });
    if (!r.ok) throw new Error(r.error);
    const [seed] = await db.select().from(replies).where(eq(replies.itemId, r.itemId));
    const [moved] = await db.select().from(attachments).where(eq(attachments.id, f!.id));
    expect(moved).toMatchObject({ replyId: seed!.id, captureId: null, uploadedByAccountUserId: t.pat.id });
  });

  it("deletes a capture's files with it: retention, and a person's deletion request", async () => {
    const t = await setup();
    const one = (await t.email({ from: "a@x.test", text: "1", attachments: [file("1.png", "image/png", "b")] })).body.captureId;
    const two = (await t.email({ from: "b@x.test", text: "2", attachments: [file("2.png", "image/png", "b")] })).body.captureId;
    const [f1] = await t.filesOf(one);
    const [f2] = await t.filesOf(two);
    expect((await exportSubject(t.ws.id, "b@x.test")).files).toMatchObject([{ name: "2.png" }]);
    expect((await deleteSubject(t.ws.id, "b@x.test", {})).counts).toMatchObject({ files: 1, captures: 1 });
    expect(await getBytes(f2!.storageKey)).toBeNull();
    expect(await getBytes(f1!.storageKey)).not.toBeNull();

    await db.update(inboundCaptures).set({ createdAt: new Date(Date.now() - 90 * 86_400_000) }).where(eq(inboundCaptures.id, one));
    await db.insert(retentionRules).values({ workspaceId: t.ws.id, kind: "captures", days: 30 });
    await sweepRetention();
    expect(await db.select().from(attachments).where(eq(attachments.id, f1!.id))).toEqual([]);
    expect(await getBytes(f1!.storageKey)).toBeNull();
  });

  it("redacts or holds files where health information is protected", async () => {
    vi.stubEnv("CRUMB_TIER", "cloud"); // where an Enterprise workspace has it
    const t = await setup({ enterprise: true, redactKinds: ["phi"], phiScanFiles: true });
    const { body } = await t.email({ from: "pat@acme.test", text: "see files", attachments: [
      file("note.txt", "text/plain", "Patient MRN: 12345678 called"), file("chart.pdf", "application/pdf", "%PDF secret"),
    ] });
    const files = await t.filesOf(body.captureId);
    const bytes = Object.fromEntries(await Promise.all(files.map(async f => [f.filename, (await getBytes(f.storageKey))!.toString()])));
    expect(bytes["note.txt"]).not.toContain("12345678");
    expect(bytes["chart.pdf"]).not.toContain("secret");
    const pdf = files.find(f => f.filename === "chart.pdf")!;
    expect(await db.select({ why: phiVault.why }).from(phiVault).where(eq(phiVault.attachmentId, pdf.id))).toEqual([{ why: "held" }]);
  });
});
