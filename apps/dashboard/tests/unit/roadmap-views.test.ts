import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, roadmapViews, workspaces } from "@crumb/db";
import { listViews, newToken, viewByToken } from "@/lib/roadmap-views";

// Private roadmap links: the token is the only key, and a revoked link is dead.
const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const made: string[] = [];

describe.skipIf(!reachable && !process.env.CI)("roadmap links", () => {
  afterAll(async () => { for (const id of made) await db.delete(workspaces).where(eq(workspaces.id, id)); });

  it("opens by token, records the visit, and stops when revoked", async () => {
    const [ws] = await db.insert(workspaces).values({ slug: `rl-${randomUUID().slice(0, 8)}`, name: "Acme" }).returning();
    made.push(ws!.id);
    const token = newToken();
    expect(token.length).toBeGreaterThanOrEqual(32);
    const [v] = await db.insert(roadmapViews).values({ workspaceId: ws!.id, name: "Board", token }).returning();

    expect(await viewByToken("short")).toBeNull();
    expect(await viewByToken(newToken())).toBeNull();
    const open = await viewByToken(token);
    expect(open).toMatchObject({ name: "Board", ws: { id: ws!.id } });
    const [after] = await db.select().from(roadmapViews).where(eq(roadmapViews.id, v!.id));
    expect(after!.lastViewedAt).not.toBeNull();
    expect((await listViews(ws!.id)).map(x => x.name)).toEqual(["Board"]);

    await db.update(roadmapViews).set({ revokedAt: new Date() }).where(eq(roadmapViews.id, v!.id));
    expect(await viewByToken(token)).toBeNull();
    expect(await listViews(ws!.id)).toEqual([]);
  });
});
