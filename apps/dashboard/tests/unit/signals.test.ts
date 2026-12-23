import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync, randomUUID, verify } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, accounts, accountUsers, items, signals, signalSources, workspaces } from "@crumb/db";
import { compareVersions, normalizeRecord } from "@/lib/signals/types";
import { parseSignalUpload } from "@/lib/signals/parse";
import { parseSignalScope, signalQuery } from "@/lib/signals/scope";
import { appleJwt } from "@/lib/signals/apple";
import { playRecord } from "@/lib/signals/google-play";
import { sourceDue, syncSignalSource } from "@/lib/signals/sync";
import { importSignals } from "@/lib/signals/upload";
import { mirrorItems } from "@/lib/signals/store";
import { releaseList, signalSummary } from "@/lib/signals/query";
import { seal } from "@/lib/crypto-at-rest";

describe("signal records", () => {
  it("orders versions as releases", () => {
    const v = ["4.9.2", "4.10.0", "4.2", "4.2.1", "10.0", "4.10.0-beta"];
    expect([...v].sort(compareVersions)).toEqual(["4.2", "4.2.1", "4.9.2", "4.10.0", "4.10.0-beta", "10.0"]);
  });

  it("caps and cleans a record, and drops one with no text", () => {
    const r = normalizeRecord({ externalId: "1", body: "  ok  ", occurredAt: new Date("2026-12-01"), rating: 7, url: "javascript:alert(1)", country: "usa", lang: "EN" })!;
    expect(r.body).toBe("ok");
    expect(r.rating).toBeNull();
    expect(r.url).toBeNull();
    expect(r.country).toBe("USA");
    expect(r.lang).toBe("en");
    expect(r.channel).toBe("production");
    expect(normalizeRecord({ externalId: "2", body: "  ", occurredAt: new Date() })).toBeNull();
  });

  it("reads a Play Console export by its own column names", () => {
    const csv = [
      "Package Name,App Version Name,Reviewer Language,Device,Review Submit Date and Time,Star Rating,Review Title,Review Text",
      "com.acme.app,4.2.1,fr,Pixel 9,2026-12-01T10:00:00Z,2,,L'appli plante au démarrage",
      "com.acme.app,4.2.1,en,Pixel 8,2026-12-02T10:00:00Z,5,,",
    ].join("\n");
    const p = parseSignalUpload(csv);
    expect(p.error).toBeUndefined();
    expect(p.skipped).toBe(1);
    expect(p.records).toHaveLength(1);
    expect(p.records[0]).toMatchObject({ appVersion: "4.2.1", lang: "fr", device: "Pixel 9", rating: 2, body: "L'appli plante au démarrage" });
    expect(p.records[0]!.meta).toMatchObject({ "Package Name": "com.acme.app" });
    // Same text and time, same id: a repeat upload adds nothing.
    expect(parseSignalUpload(csv).records[0]!.externalId).toBe(p.records[0]!.externalId);
  });

  it("reads NDJSON and JSON arrays, and refuses junk", () => {
    expect(parseSignalUpload('{"text":"a","channel":"TestFlight"}\n{"text":"b"}').records.map(r => r.channel ?? "production")).toEqual(["beta", "production"]);
    expect(parseSignalUpload('[{"comment":"x","platform":"iPhone"}]').records[0]!.platform).toBe("ios");
    expect(parseSignalUpload("[1,").error).toMatch(/parse/);
    expect(parseSignalUpload("").error).toBeTruthy();
  });

  it("keeps the scope in the URL with defaults left out", () => {
    const s = parseSignalScope({ t: "7d", channel: "beta", rating: "low", version: "4.2" });
    expect(signalQuery(s)).toBe("?t=7d&channel=beta&version=4.2&rating=low");
    expect(signalQuery(parseSignalScope({ t: "bogus", rating: "9" }))).toBe("");
  });

  it("signs an App Store Connect token Apple can check", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const jwt = appleJwt("2X9R4HXF34", "57246542-96fe-1a63-e053-0824d011072a", pem, 1_800_000_000);
    const [h, b, sig] = jwt.split(".");
    expect(JSON.parse(Buffer.from(h!, "base64url").toString())).toEqual({ alg: "ES256", kid: "2X9R4HXF34", typ: "JWT" });
    expect(JSON.parse(Buffer.from(b!, "base64url").toString())).toMatchObject({ aud: "appstoreconnect-v1", exp: 1_800_000_900 });
    expect(verify("sha256", Buffer.from(`${h}.${b}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(sig!, "base64url"))).toBe(true);
  });

  it("turns a Play review into a signal", () => {
    const r = playRecord({ reviewId: "gp:1", authorName: "Ana", comments: [{ userComment: {
      text: " Crashes on login ", lastModified: { seconds: "1765000000" }, starRating: 1, reviewerLanguage: "pt_BR",
      androidOsVersion: 35, appVersionName: "4.2.1", deviceMetadata: { manufacturer: "Google", productName: "Pixel 9" },
    } }] }, "com.acme.app")!;
    expect(r).toMatchObject({ body: "Crashes on login", rating: 1, lang: "pt", appVersion: "4.2.1", device: "Google Pixel 9", platform: "android", osVersion: "Android API 35" });
    expect(playRecord({ reviewId: "gp:2", comments: [] }, "com.acme.app")).toBeNull();
  });

  it("waits out failures with backoff and skips paused sources", () => {
    const now = Date.now();
    const base = { status: "active", error: null, failures: 0, updatedAt: new Date(now), lastSyncedAt: null };
    expect(sourceDue(base, now)).toBe(true);
    expect(sourceDue({ ...base, lastSyncedAt: new Date(now - 60_000) }, now)).toBe(false);
    expect(sourceDue({ ...base, failures: 2, error: "transient" }, now + 29 * 60_000)).toBe(false);
    expect(sourceDue({ ...base, failures: 2, error: "transient" }, now + 31 * 60_000)).toBe(true);
    expect(sourceDue({ ...base, status: "error", error: "auth" }, now)).toBe(false);
    expect(sourceDue({ ...base, status: "paused" }, now)).toBe(false);
  });
});

describe("signal sources (stand-in APIs)", () => {
  let workspaceId: string | null = null;
  afterAll(async () => { if (workspaceId) await db.delete(workspaces).where(eq(workspaces.id, workspaceId)); });
  afterEach(() => { vi.unstubAllGlobals(); });

  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("pulls App Store reviews with their version, then only what's new", async () => {
    const [ws] = await db.insert(workspaces).values({ slug: `sig-${randomUUID().slice(0, 8)}`, name: "Signals" }).returning();
    workspaceId = ws!.id;
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const [src] = await db.insert(signalSources).values({
      workspaceId, kind: "appstore", name: "iOS app",
      config: { appId: "1234567890", keyId: "2X9R4HXF34", issuerId: "57246542-96fe-1a63-e053-0824d011072a" },
      secret: seal(privateKey.export({ type: "pkcs8", format: "pem" }).toString()),
    }).returning();
    const recent = new Date(Date.now() - 86_400_000).toISOString();
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: URL | string, init?: RequestInit) => {
      const u = new URL(String(url));
      calls.push(u.pathname);
      expect(String((init?.headers as Record<string, string>).authorization)).toMatch(/^Bearer ey/);
      if (u.pathname.endsWith("/appStoreVersions")) return json({ data: [
        { id: "v2", type: "appStoreVersions", attributes: { versionString: "4.2.1", createdDate: recent } },
        { id: "v1", type: "appStoreVersions", attributes: { versionString: "4.2.0", createdDate: "2026-10-01T00:00:00Z" } },
      ] });
      if (u.pathname === "/v1/appStoreVersions/v2/customerReviews") return json({ data: [
        { id: "r1", type: "customerReviews", attributes: { rating: 1, title: "Crash", body: "Crashes when I log in", reviewerNickname: "kim", createdDate: recent, territory: "USA" } },
      ] });
      if (u.pathname === "/v1/appStoreVersions/v1/customerReviews") return json({ data: [] });
      if (u.pathname === "/v1/apps/1234567890/customerReviews") return json({ data: [
        { id: "r1", type: "customerReviews", attributes: { rating: 1, title: "Crash", body: "Crashes when I log in", createdDate: recent } },
        { id: "r0", type: "customerReviews", attributes: { rating: 4, body: "Old version review", createdDate: recent } },
      ] });
      return json({ errors: [] }, 404);
    }));
    const r = await syncSignalSource(src!.id);
    expect(r).toEqual({ ok: true, written: 2, more: false });
    const rows = await db.select().from(signals).where(eq(signals.workspaceId, workspaceId));
    const byId = Object.fromEntries(rows.map(x => [x.externalId, x]));
    expect(byId.r1).toMatchObject({ appVersion: "4.2.1", rating: 1, platform: "ios", country: "USA", channel: "production", sourceId: src!.id });
    expect(byId.r0!.appVersion).toBeNull();
    const [after] = await db.select().from(signalSources).where(eq(signalSources.id, src!.id));
    expect(after!.cursor).toBe(recent);
    expect(after!.lastSyncedAt).toBeTruthy();
    expect(calls.filter(c => c.endsWith("customerReviews"))).toHaveLength(3);
  });

  it("records an auth failure and keeps the cursor", async () => {
    const [src] = await db.insert(signalSources).values({
      workspaceId: workspaceId!, kind: "googleplay", name: "Android",
      config: { packageName: "com.acme.app" }, secret: seal(JSON.stringify({ client_email: "x@y.iam.gserviceaccount.com", private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString() })),
      cursor: "2026-12-01T00:00:00.000Z",
    }).returning();
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: "invalid_grant" }, 401)));
    expect(await syncSignalSource(src!.id)).toEqual({ ok: false, error: "auth" });
    const [after] = await db.select().from(signalSources).where(eq(signalSources.id, src!.id));
    expect(after).toMatchObject({ status: "error", error: "auth", failures: 1, cursor: "2026-12-01T00:00:00.000Z", syncingSince: null });
  });

  it("pulls Google Play reviews through a service account token", async () => {
    const [src] = await db.insert(signalSources).values({
      workspaceId: workspaceId!, kind: "googleplay", name: "Android 2",
      config: { packageName: "com.acme.app" }, secret: seal(JSON.stringify({ client_email: "x@y.iam.gserviceaccount.com", private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString() })),
    }).returning();
    const secs = String(Math.floor(Date.now() / 1000) - 3600);
    vi.stubGlobal("fetch", vi.fn(async (url: URL | string) => {
      const u = new URL(String(url));
      if (u.hostname === "oauth2.googleapis.com") return json({ access_token: "ya29.x" });
      if (!u.searchParams.get("token")) return json({ reviews: [{ reviewId: "g1", comments: [{ userComment: { text: "Love it", starRating: 5, lastModified: { seconds: secs }, appVersionName: "4.2.1" } }] }], tokenPagination: { nextPageToken: "p2" } });
      return json({ reviews: [{ reviewId: "g2", comments: [{ userComment: { text: "Battery drain", starRating: 2, lastModified: { seconds: secs }, appVersionName: "4.2.0" } }] }] });
    }));
    expect(await syncSignalSource(src!.id)).toEqual({ ok: true, written: 2, more: false });
  });

  it("uploads, links accounts by name, mirrors requests and compares releases", async () => {
    const [acct] = await db.insert(accounts).values({ workspaceId: workspaceId!, name: "Harbor" }).returning();
    const up = await importSignals(workspaceId!, [
      "text,date,rating,app version,platform,account,channel",
      `Login loops,${new Date().toISOString()},1,4.2.1,ios,harbor,`,
      `Beta build feels faster,${new Date().toISOString()},,4.3.0,ios,,TestFlight`,
    ].join("\n"));
    expect(up).toEqual({ ok: true, written: 2, skipped: 0 });
    const again = await importSignals(workspaceId!, "text\nLogin loops");
    expect(again.ok).toBe(true);
    const [linked] = await db.select().from(signals).where(sql`${signals.workspaceId} = ${workspaceId} AND ${signals.body} = 'Login loops' AND ${signals.kind} = 'api' AND ${signals.accountId} IS NOT NULL`);
    expect(linked!.accountId).toBe(acct!.id);

    const [au] = await db.insert(accountUsers).values({ workspaceId: workspaceId!, accountId: acct!.id, name: "P", initials: "P", email: `${randomUUID()}@x.test` }).returning();
    await db.insert(items).values({ workspaceId: workspaceId!, accountId: acct!.id, submitterId: au!.id, seq: 1, shortId: "SIG-1", title: "Dark mode", type: "idea",
      context: { app_version: "4.2.1", platform: "ios", channel: "beta", device: "iPhone16,2" } });
    await mirrorItems(new Date(Date.now() - 60_000));
    await mirrorItems(new Date(Date.now() - 60_000)); // a second run adds nothing
    const mirrored = await db.select().from(signals).where(sql`${signals.workspaceId} = ${workspaceId} AND ${signals.kind} = 'crumb'`);
    expect(mirrored).toHaveLength(1);
    const m = mirrored[0];
    expect(m).toMatchObject({ appVersion: "4.2.1", platform: "ios", channel: "beta", device: "iPhone16,2" });

    const scope = parseSignalScope({ t: "30d" });
    const sum = await signalSummary(workspaceId!, scope);
    expect(sum.beta).toBe(2);
    expect(sum.total).toBeGreaterThanOrEqual(4);
    const rel = await releaseList(workspaceId!, { ...scope, channel: "all" }, "ios");
    expect(rel.map(r => r.version)).toEqual(["4.3.0", "4.2.1"]);
    expect(rel[1]).toMatchObject({ beta: 1 });
  });

  // The copy covers every workspace in one statement, so a workspace deleted
  // at that moment must not stop it for the others.
  it("still mirrors requests when another workspace is deleted at the same time", async () => {
    const tag = randomUUID().slice(0, 8);
    const [gone] = await db.insert(workspaces).values({ slug: `gone-${tag}`, name: "Gone" }).returning();
    const add = async (ws: string, shortId: string, seq: number) => {
      const [a] = await db.insert(accounts).values({ workspaceId: ws, name: `Co ${shortId}` }).returning();
      const [u] = await db.insert(accountUsers).values({ workspaceId: ws, accountId: a!.id, name: "P", initials: "P", email: `${randomUUID()}@x.test` }).returning();
      const [i] = await db.insert(items).values({ workspaceId: ws, accountId: a!.id, submitterId: u!.id, seq, shortId, title: shortId, type: "idea" }).returning();
      return i!.id;
    };
    await add(gone!.id, "GONE-1", 1);
    const kept = await add(workspaceId!, "SIG-2", 2);

    let mirror!: Promise<number>;
    await db.transaction(async tx => {
      await tx.delete(workspaces).where(eq(workspaces.id, gone!.id));
      mirror = mirrorItems(new Date(Date.now() - 60_000));
      mirror.catch(() => {});
      // Commit only once the copy is waiting on the deleted workspace.
      await vi.waitFor(async () => {
        const [w] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%crumb_mirror_items%'`);
        expect(w!.n).toBeGreaterThan(0);
      }, { timeout: 4000 });
    });
    await mirror;
    const rows = await db.select().from(signals).where(eq(signals.itemId, kept));
    expect(rows).toHaveLength(1);
  });
});
