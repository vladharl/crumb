import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { eq, sql } from "drizzle-orm";
import { db, accounts, accountUsers, items, pushDevices, pushKeys, workspaces, workspaceUsers, type Workspace } from "@crumb/db";
import { sign } from "@/lib/jwt";
import { seal } from "@/lib/crypto-at-rest";
import { MAX_DEVICES, pushReply, readFirebaseKey } from "@/lib/push";
import { createItemReply } from "@/lib/items/mutations";
import { rolePerms } from "@/lib/permissions";
import { deleteSubject, exportSubject } from "@/lib/privacy/subject";
import { DELETE, POST } from "@/app/api/v1/devices/route";

// Push notifications for replies, against Postgres and a stand-in Google.

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const KEY = JSON.stringify({ type: "service_account", project_id: "plateful-app", client_email: "x@plateful-app.iam.gserviceaccount.com", private_key: privateKey });

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe("the Firebase key", () => {
  it("takes a service account and nothing else", () => {
    expect(readFirebaseKey(KEY)?.projectId).toBe("plateful-app");
    expect(readFirebaseKey("{}")).toBeNull();
    expect(readFirebaseKey("no")).toBeNull();
    // The project id goes into a URL.
    expect(readFirebaseKey(KEY.replace("plateful-app\"", "a/../b\""))).toBeNull();
  });
});

describe.skipIf(!reachable && !process.env.CI)("push for replies", () => {
  let google: Server;
  let tokenStatus = 200;
  const sent: Array<{ path: string; message: any }> = [];
  let ws: Workspace;
  const people: Array<{ id: string; email: string }> = [];

  beforeAll(async () => {
    google = createServer(async (req, res) => {
      let body = "";
      for await (const c of req) body += c;
      if (req.url === "/token") { res.writeHead(tokenStatus, { "content-type": "application/json" }); return res.end('{"access_token":"tok"}'); }
      const { message } = JSON.parse(body);
      sent.push({ path: req.url!, message });
      res.writeHead(message.token.startsWith("gone") ? 404 : 200);
      res.end("{}");
    });
    await new Promise<void>(r => google.listen(0, "127.0.0.1", r));
    vi.stubEnv("CRUMB_SIGNALS_TEST_ORIGIN", `http://127.0.0.1:${(google.address() as AddressInfo).port}`);
    [ws] = await db.insert(workspaces).values({ slug: `push-${randomUUID().slice(0, 8)}`, name: "Plateful" }).returning() as [Workspace];
    const [acc] = await db.insert(accounts).values({ workspaceId: ws.id, name: "Acme" }).returning({ id: accounts.id });
    for (const name of ["ana", "ben"]) {
      const email = `${name}-${randomUUID().slice(0, 6)}@example.com`;
      const [p] = await db.insert(accountUsers).values({ workspaceId: ws.id, accountId: acc!.id, email, name, initials: "AB" }).returning({ id: accountUsers.id });
      people.push({ id: p!.id, email });
    }
  });
  beforeEach(async () => {
    sent.length = 0;
    tokenStatus = 200;
    await db.delete(pushDevices).where(eq(pushDevices.workspaceId, ws.id));
    await db.delete(pushKeys).where(eq(pushKeys.workspaceId, ws.id));
    await db.insert(pushKeys).values({ workspaceId: ws.id, projectId: "plateful-app", key: seal(KEY) });
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    google.close();
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  });

  const call = (who: number, body: object, method = "POST") => (method === "POST" ? POST : DELETE)(new Request("http://c.test/api/v1/devices", {
    method, body: JSON.stringify(body),
    headers: { "content-type": "application/json", authorization: `Bearer ${sign({ iss: ws.slug, sub: people[who]!.email, name: "x", account_name: "Acme", exp: Math.floor(Date.now() / 1000) + 600 }, ws.signingSecret)}` },
  }));
  const phone = (n: string) => `${n}-token-0123456789`;
  const push = (who: number, w = ws) => pushReply(w, { accountUserId: people[who]!.id, locale: null }, { shortId: "FB-1", title: "Order screen freezes" });

  it("tells the customer's phones, in their language, without the message", async () => {
    expect((await call(0, { token: phone("a"), platform: "ios", locale: "fr-CA" })).status).toBe(200);
    expect(await push(0)).toBe(1);
    expect(sent[0]!.path).toBe("/v1/projects/plateful-app/messages:send");
    expect(sent[0]!.message.notification).toEqual({ title: "Plateful", body: "Nouvelle réponse: Order screen freezes" });
    expect(sent[0]!.message.data).toEqual({ crumb_request: "FB-1" });
    expect(await push(1)).toBe(0);
  });

  it("goes out with a reply, not with a note, and not when muted", async () => {
    const [mate] = await db.insert(workspaceUsers).values({ workspaceId: ws.id, email: `${randomUUID()}@x.test`, name: "Marcus", initials: "M", role: "pm" }).returning();
    const [person] = await db.select().from(accountUsers).where(eq(accountUsers.id, people[0]!.id));
    await db.insert(items).values({ workspaceId: ws.id, accountId: person!.accountId, submitterId: person!.id, title: "Tips are missing", body: "", type: "bug", shortId: "FB-7", seq: 7 });
    await call(0, { token: phone("a"), platform: "android" });
    const reply = (internal: boolean) => createItemReply({ workspaceId: ws.id, actorWorkspaceUserId: mate!.id, role: "pm", perms: rolePerms("pm") }, { itemShortId: "FB-7", body: "Secret detail", internal });
    expect(await reply(false)).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5_000 });
    expect(sent[0]!.message.data.crumb_request).toBe("FB-7");
    expect(JSON.stringify(sent)).not.toContain("Secret detail");
    await reply(true);
    await db.update(accountUsers).set({ notifyReplies: false }).where(eq(accountUsers.id, person!.id));
    await reply(false);
    await new Promise(r => setTimeout(r, 400));
    expect(sent).toHaveLength(1);
    await db.update(accountUsers).set({ notifyReplies: true }).where(eq(accountUsers.id, person!.id));
  });

  it("leaves the title out with health data protection on", async () => {
    await call(0, { token: phone("a"), platform: "ios" });
    vi.stubEnv("CRUMB_TIER", "cloud");
    await push(0, { ...ws, enterprise: true, redactKinds: ["phi"] });
    expect(sent[0]!.message.notification).toEqual({ title: "Plateful", body: "New reply" });
    vi.stubEnv("CRUMB_TIER", "");
  });

  it("moves a shared phone to whoever signed in last, and forgets it at sign-out", async () => {
    await call(0, { token: phone("a"), platform: "android" });
    await call(1, { token: phone("a"), platform: "android" });
    expect(await push(0)).toBe(0);
    expect(await push(1)).toBe(1);
    // Someone else can't sign it out.
    await call(0, { token: phone("a") }, "DELETE");
    expect(await push(1)).toBe(1);
    await call(1, { token: phone("a") }, "DELETE");
    expect(await push(1)).toBe(0);
  });

  it("drops a phone the app was removed from, and stops on a refused key", async () => {
    await call(0, { token: phone("gone"), platform: "ios" });
    await call(0, { token: phone("b"), platform: "ios" });
    expect(await push(0)).toBe(1);
    expect(await db.select().from(pushDevices).where(eq(pushDevices.workspaceId, ws.id))).toHaveLength(1);
    tokenStatus = 401;
    expect(await push(0)).toBe(0);
    const [k] = await db.select().from(pushKeys).where(eq(pushKeys.workspaceId, ws.id));
    expect(k!.brokenAt).not.toBeNull();
  });

  it("keeps the newest ten phones", async () => {
    for (let i = 0; i < MAX_DEVICES + 2; i++) await call(0, { token: phone(`p${i}`), platform: "ios" });
    const left = await db.select().from(pushDevices).where(eq(pushDevices.accountUserId, people[0]!.id));
    expect(left.map(d => d.token).sort()).toEqual(Array.from({ length: MAX_DEVICES }, (_, i) => phone(`p${i + 2}`)).sort());
  });

  it("refuses a bad token, a missing platform and no sign-in", async () => {
    expect((await call(0, { token: "x", platform: "ios" })).status).toBe(400);
    expect((await call(0, { token: phone("a") })).status).toBe(400);
    expect((await POST(new Request("http://c.test", { method: "POST", body: JSON.stringify({ token: phone("a"), platform: "ios" }) }))).ok).toBe(false);
  });

  it("exports and erases the phones with the person", async () => {
    await call(1, { token: phone("z"), platform: "ios" });
    expect((await exportSubject(ws.id, people[1]!.email)).phones).toHaveLength(1);
    await deleteSubject(ws.id, people[1]!.email, {});
    expect(await db.select().from(pushDevices).where(eq(pushDevices.workspaceId, ws.id))).toHaveLength(0);
  });
});
