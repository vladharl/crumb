import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { db, savedViews, workspaces, workspaceUsers } from "@crumb/db";

// Saved views on the roadmap and in the inbox: who sees one, who may change or
// share it, and what stays when its maker leaves. Runs against Postgres
// (DATABASE_URL, migrated); the session is faked.

const h = vi.hoisted(() => ({ session: null as unknown }));
vi.mock("@/lib/server", () => ({ getActiveSession: async () => h.session }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("server-only", () => ({}));

import { createView, deleteView, shareView, updateView } from "@/lib/views/actions";
import { dropOwnViews, loadViews, shareWith } from "@/lib/views/db";
import { withPerms } from "./_perms";

const reachable = await db.execute(sql`select 1`).then(() => true, () => false);
const F = `f=${encodeURIComponent('{"j":"and","c":[["stage","is",["now"]]]}')}`;

describe.skipIf(!reachable && !process.env.CI)("saved views", () => {
  const made: string[] = [];
  type Who = { id: string; as: () => void; session: Parameters<typeof loadViews>[0] };
  let maker: Who, pm: Who, viewer: Who, admin: Who, stranger: Who;

  async function team(slug: string, roles: Array<"admin" | "pm" | "viewer">): Promise<Who[]> {
    const [ws] = await db.insert(workspaces).values({ slug: `${slug}-${randomUUID().slice(0, 8)}`, name: slug }).returning();
    made.push(ws!.id);
    const users = await db.insert(workspaceUsers).values(roles.map((role, i) => ({ workspaceId: ws!.id, email: `${i}@${slug}.test`, name: `${role} ${i}`, initials: "XX", role }))).returning();
    return users.map(u => {
      const session = { workspace: ws!, user: withPerms(u) } as unknown as Who["session"];
      return { id: u.id, session, as: () => { h.session = session; } };
    });
  }
  beforeAll(async () => {
    [maker, pm, viewer, admin] = await team("views", ["pm", "pm", "viewer", "admin"]) as [Who, Who, Who, Who];
    [stranger] = await team("other", ["admin"]) as [Who];
  });
  afterAll(async () => { if (made.length) await db.delete(workspaces).where(inArray(workspaces.id, made)); });

  const names = async (w: Who, page: "roadmap" | "inbox" = "roadmap") => (await loadViews(w.session, page)).map(v => v.name);
  async function make(w: Who, name: string, audience: "everyone" | "some" | "me", people: string[] = [], page: "roadmap" | "inbox" = "roadmap", q = F) {
    w.as();
    const r = await createView(page, name, q, audience, people);
    if (!r.ok) throw new Error(r.error);
    return r.view;
  }

  it("shows a view to everyone, to the people picked, or to its maker alone", async () => {
    await make(maker, "All of us", "everyone");
    await make(maker, "Two of us", "some", [pm.id, stranger.id]);
    await make(maker, "Mine", "me", [pm.id]);
    expect(await names(maker)).toEqual(["All of us", "Mine", "Two of us"]);
    expect(await names(pm)).toEqual(["All of us", "Two of us"]);
    expect(await names(viewer)).toEqual(["All of us"]);
    expect(await names(admin)).toEqual(["All of us"]);
    // Another workspace never does, also when its person's id was sent along.
    expect(await names(stranger)).toEqual([]);
    expect(await names(maker, "inbox")).toEqual([]);
    // Only its maker is told who else has it.
    expect((await loadViews(maker.session, "roadmap")).find(v => v.name === "Two of us")).toMatchObject({ mine: true, people: [pm.id] });
    expect((await loadViews(pm.session, "roadmap")).find(v => v.name === "Two of us")).toMatchObject({ mine: false, people: [] });
    expect((await shareWith(maker.session)).map(p => p.id).sort()).toEqual([pm.id, viewer.id, admin.id].sort());
  });

  it("lets only the maker change, share or delete it", async () => {
    const v = await make(maker, "Hands off", "everyone");
    for (const w of [pm, viewer, admin, stranger]) {
      w.as();
      expect(await updateView(v.id, "as=list")).toEqual({ ok: false, error: "not_found" });
      expect(await shareView(v.id, "me", [])).toEqual({ ok: false, error: "not_found" });
      expect(await deleteView(v.id)).toEqual({ ok: false, error: "not_found" });
    }
    maker.as();
    expect(await updateView(v.id, "as=list&junk=1")).toEqual({ ok: true, query: "as=list" });
    expect(await shareView(v.id, "some", [viewer.id, stranger.id])).toEqual({ ok: true, people: [viewer.id] });
    expect(await names(pm)).not.toContain("Hands off");
    expect(await names(viewer)).toContain("Hands off");
    expect(await deleteView(v.id)).toEqual({ ok: true });
    expect(await names(viewer)).not.toContain("Hands off");
  });

  it("lets someone who can't edit keep views, and not share them", async () => {
    viewer.as();
    expect(await createView("roadmap", "Look at this", F, "everyone", [])).toEqual({ ok: false, error: "forbidden" });
    const own = await make(viewer, "For me", "me");
    expect(await shareView(own.id, "some", [pm.id])).toEqual({ ok: false, error: "forbidden" });
    expect(await updateView(own.id, "as=list")).toMatchObject({ ok: true });
  });

  it("checks the name and what is saved", async () => {
    maker.as();
    expect(await createView("roadmap", "   ", F, "me", [])).toEqual({ ok: false, error: "name_required" });
    expect(await createView("roadmap", "x".repeat(61), F, "me", [])).toEqual({ ok: false, error: "name_too_long" });
    expect(await createView("roadmap", "Nothing on", "as=board", "me", [])).toMatchObject({ ok: false });
    await make(maker, " Bugs ", "me", [], "inbox", "?type=bug&compose=1&tab=all");
    const [bugs] = await loadViews(maker.session, "inbox");
    expect(bugs).toMatchObject({ name: "Bugs" });
    expect(new URLSearchParams(bugs!.query).get("f")).toBe('{"j":"and","c":[["type","is",["bug"]]]}');
    expect(await createView("inbox", "Bugs", "type=idea", "me", [])).toMatchObject({ ok: false });
  });

  it("keeps a shared view when its maker leaves, for an admin to look after", async () => {
    const kept = await make(pm, "Team plan", "everyone");
    const gone = await make(pm, "Private plan", "me");
    await db.transaction(async tx => {
      await dropOwnViews(tx, pm.id);
      await tx.delete(workspaceUsers).where(eq(workspaceUsers.id, pm.id));
    });
    expect(await db.select().from(savedViews).where(eq(savedViews.id, gone.id))).toHaveLength(0);
    expect(await names(viewer)).toContain("Team plan");
    maker.as();
    expect(await deleteView(kept.id)).toEqual({ ok: false, error: "not_found" });
    admin.as();
    expect(await shareView(kept.id, "me", [])).toEqual({ ok: true, people: [] });
    expect(await names(viewer)).not.toContain("Team plan");
    expect((await loadViews(admin.session, "roadmap")).find(v => v.id === kept.id)).toMatchObject({ mine: true });
  });
});
