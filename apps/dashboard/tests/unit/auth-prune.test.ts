import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { apiKeys, db, magicTokens, oauthClients, oauthCodes, oauthRefreshTokens, sessions, workspaces, workspaceUsers } from "@crumb/db";
import { pruneExpiredAuth } from "@/lib/auth-sweep";

// The sweep cron clears ended sign-ins and keeps everything still in use.

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);

describe.skipIf(!reachable && !process.env.CI)("pruneExpiredAuth", () => {
  const made: string[] = [];
  afterAll(async () => { if (made.length) await db.delete(workspaces).where(inArray(workspaces.id, made)); });

  it("deletes what ended and keeps live rows and API keys", async () => {
    const at = (days: number) => new Date(Date.now() + days * 86_400_000);
    const id = () => randomUUID().replaceAll("-", "");
    const [ws] = await db.insert(workspaces).values({ slug: `prune-${id().slice(0, 8)}`, name: "Prune" }).returning();
    made.push(ws!.id);
    const [u] = await db.insert(workspaceUsers).values({ workspaceId: ws!.id, email: "v@prune.test", name: "V", initials: "V" }).returning();
    const own = { workspaceId: ws!.id, workspaceUserId: u!.id };
    const [app] = await db.insert(oauthClients).values({ workspaceId: ws!.id, name: "App", clientId: id(), secretHash: id(), redirectUris: ["https://app.test"] }).returning();
    const grant = { clientId: app!.id, workspaceUserId: u!.id, scopes: ["read"] };
    const key = { workspaceId: ws!.id, createdByWorkspaceUserId: u!.id, prefix: "p" };
    await db.insert(sessions).values([{ ...own, tokenHash: `old${id()}`, expiresAt: at(-1) }, { ...own, tokenHash: `live${id()}`, expiresAt: at(1) }]);
    await db.insert(magicTokens).values([{ ...own, token: `old${id()}`, expiresAt: at(-2) }, { ...own, token: `live${id()}`, expiresAt: at(-0.5) }]);
    await db.insert(oauthCodes).values([
      { ...grant, codeHash: `old${id()}`, redirectUri: "https://app.test", expiresAt: at(-2) }, { ...grant, codeHash: `live${id()}`, redirectUri: "https://app.test", expiresAt: at(1) }]);
    await db.insert(oauthRefreshTokens).values([{ ...grant, tokenHash: `old${id()}`, expiresAt: at(-31) }, { ...grant, tokenHash: `live${id()}`, expiresAt: at(1) }]);
    await db.insert(apiKeys).values([
      { ...key, name: "old token", tokenHash: id(), oauthClientId: app!.id, expiresAt: at(-31) },
      { ...key, name: "live token", tokenHash: id(), oauthClientId: app!.id, expiresAt: at(1) },
      { ...key, name: "api key", tokenHash: id() },
    ]);

    await pruneExpiredAuth();

    const left = async (t: typeof sessions | typeof magicTokens | typeof oauthCodes | typeof oauthRefreshTokens, col: "tokenHash" | "token" | "codeHash") =>
      (await db.select().from(t).where(eq(t.workspaceUserId, u!.id))).map(r => String((r as Record<string, unknown>)[col]).slice(0, 4));
    expect(await left(sessions, "tokenHash")).toEqual(["live"]);
    expect(await left(magicTokens, "token")).toEqual(["live"]);
    expect(await left(oauthCodes, "codeHash")).toEqual(["live"]);
    expect(await left(oauthRefreshTokens, "tokenHash")).toEqual(["live"]);
    expect((await db.select().from(apiKeys).where(eq(apiKeys.workspaceId, ws!.id))).map(r => r.name).sort()).toEqual(["api key", "live token"]);
  });
});
