import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db, signalTaxonomyVersions, signalTopics, signals, type TaxonomySnapshot } from "@crumb/db";
import { unit } from "./cluster";

// The topic tree's history. Every change (AI or teammate) writes the next
// version with a snapshot of the whole tree, so any report can name the
// version it was made with and the tree can be read as it was.

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function bumpTaxonomy(tx: Tx | typeof db, workspaceId: string, note: string, by: string | null): Promise<number> {
  // One writer at a time per workspace: the advisory lock orders version numbers.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`taxonomy:${workspaceId}`}))`);
  const tree = await tx.select({ id: signalTopics.id, parentId: signalTopics.parentId, name: signalTopics.name, status: signalTopics.status })
    .from(signalTopics).where(eq(signalTopics.workspaceId, workspaceId));
  const [cur] = await tx.execute<{ v: number }>(sql`SELECT coalesce(max(version), 0)::int AS v FROM signal_taxonomy_versions WHERE workspace_id = ${workspaceId}`);
  const version = (cur?.v ?? 0) + 1;
  await tx.insert(signalTaxonomyVersions).values({ workspaceId, version, note: note.slice(0, 300), byWorkspaceUserId: by, snapshot: tree as TaxonomySnapshot });
  return version;
}

export async function currentTaxonomyVersion(workspaceId: string): Promise<number> {
  const [r] = await db.execute<{ v: number }>(sql`SELECT coalesce(max(version), 0)::int AS v FROM signal_taxonomy_versions WHERE workspace_id = ${workspaceId}`);
  return r?.v ?? 0;
}

export type TopicEdit =
  | { kind: "rename"; name: string; description: string | null }
  | { kind: "move"; parentId: string | null }
  | { kind: "merge"; intoId: string }
  | { kind: "retire" }
  | { kind: "confirm" };

export type EditResult = { ok: true; version: number } | { ok: false; error: string };

export async function editTopic(workspaceId: string, topicId: string, edit: TopicEdit, by: string | null): Promise<EditResult> {
  return db.transaction(async tx => {
    const [t] = await tx.select().from(signalTopics).where(and(eq(signalTopics.id, topicId), eq(signalTopics.workspaceId, workspaceId))).limit(1);
    if (!t) return { ok: false as const, error: "That topic no longer exists." };
    let note: string;
    if (edit.kind === "rename") {
      const name = edit.name.replace(/\s+/g, " ").trim().slice(0, 80);
      if (!name) return { ok: false as const, error: "Name the topic." };
      const dupe = await tx.select({ id: signalTopics.id }).from(signalTopics)
        .where(and(eq(signalTopics.workspaceId, workspaceId), sql`lower(${signalTopics.name}) = ${name.toLowerCase()}`, sql`${signalTopics.id} <> ${topicId}`, sql`${signalTopics.status} <> 'retired'`)).limit(1);
      if (dupe.length) return { ok: false as const, error: "Another topic has that name." };
      await tx.update(signalTopics).set({ name, description: edit.description?.trim().slice(0, 300) || null, status: t.status === "emerging" ? "active" : t.status, updatedAt: new Date() }).where(eq(signalTopics.id, topicId));
      note = t.name === name ? `Edited "${name}"` : `Renamed "${t.name}" to "${name}"`;
    } else if (edit.kind === "move") {
      if (edit.parentId === topicId) return { ok: false as const, error: "A topic can't sit under itself." };
      if (edit.parentId) {
        const [p] = await tx.select().from(signalTopics).where(and(eq(signalTopics.id, edit.parentId), eq(signalTopics.workspaceId, workspaceId))).limit(1);
        if (!p || p.parentId) return { ok: false as const, error: "Topics go two levels deep: pick a top-level topic." };
        const [kids] = await tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM signal_topics WHERE parent_id = ${topicId}`);
        if ((kids?.n ?? 0) > 0) return { ok: false as const, error: "This topic has sub-topics. Move them first." };
        note = `Moved "${t.name}" under "${p.name}"`;
      } else note = `Made "${t.name}" a top-level topic`;
      await tx.update(signalTopics).set({ parentId: edit.parentId, updatedAt: new Date() }).where(eq(signalTopics.id, topicId));
    } else if (edit.kind === "merge") {
      if (edit.intoId === topicId) return { ok: false as const, error: "Pick another topic." };
      const [into] = await tx.select().from(signalTopics).where(and(eq(signalTopics.id, edit.intoId), eq(signalTopics.workspaceId, workspaceId))).limit(1);
      if (!into || into.status === "retired") return { ok: false as const, error: "That topic no longer exists." };
      if (into.parentId === topicId) return { ok: false as const, error: "Merge a sub-topic into its parent from the sub-topic." };
      await tx.update(signals).set({ topicId: into.id }).where(and(eq(signals.workspaceId, workspaceId), eq(signals.topicId, topicId)));
      await tx.execute(sql`
        UPDATE signals SET aspects = (
          SELECT jsonb_agg(CASE WHEN a->>'t' = ${topicId} THEN jsonb_set(a, '{t}', to_jsonb(${into.id}::text)) ELSE a END)
          FROM jsonb_array_elements(aspects) a)
        WHERE workspace_id = ${workspaceId} AND aspects @> ${JSON.stringify([{ t: topicId }])}::jsonb`);
      await tx.update(signalTopics).set({ parentId: into.parentId ? into.parentId : into.id }).where(eq(signalTopics.parentId, topicId));
      // The merged topic's centroid joins the target's, weighted by size.
      if (t.centroid || into.centroid) {
        const c = t.centroid && into.centroid
          ? unit(into.centroid.map((x, i) => x * Math.max(into.centroidN, 1) + t.centroid![i]! * Math.max(t.centroidN, 1)))
          : (into.centroid ?? t.centroid)!;
        await tx.update(signalTopics).set({ centroid: c, centroidN: into.centroidN + t.centroidN, updatedAt: new Date() }).where(eq(signalTopics.id, into.id));
      }
      await tx.delete(signalTopics).where(eq(signalTopics.id, topicId));
      note = `Merged "${t.name}" into "${into.name}"`;
    } else if (edit.kind === "retire") {
      // Its sub-topics retire with it, so their signals also go back to no topic.
      await tx.execute(sql`UPDATE signals SET topic_id = NULL, topic_source = NULL, topic_score = NULL
        WHERE workspace_id = ${workspaceId} AND topic_id IN (SELECT id FROM signal_topics WHERE id = ${topicId} OR parent_id = ${topicId})`);
      await tx.update(signalTopics).set({ status: "retired", updatedAt: new Date() }).where(eq(signalTopics.id, topicId));
      await tx.update(signalTopics).set({ status: "retired", updatedAt: new Date() }).where(eq(signalTopics.parentId, topicId));
      note = `Retired "${t.name}"`;
    } else {
      if (t.status !== "emerging") return { ok: false as const, error: "Only a new topic needs confirming." };
      await tx.update(signalTopics).set({ status: "active", updatedAt: new Date() }).where(eq(signalTopics.id, topicId));
      note = `Confirmed "${t.name}"`;
    }
    const version = await bumpTaxonomy(tx, workspaceId, note, by);
    return { ok: true as const, version };
  });
}

// A teammate's own topic. Its centroid comes from its name and description
// (embedded like a signal), so it starts catching signals on the next run.
export async function createTopic(workspaceId: string, input: { name: string; description: string | null; parentId: string | null; centroid: number[] | null }, by: string | null): Promise<EditResult & { id?: string }> {
  const name = input.name.replace(/\s+/g, " ").trim().slice(0, 80);
  if (!name) return { ok: false, error: "Name the topic." };
  return db.transaction(async tx => {
    const dupe = await tx.select({ id: signalTopics.id }).from(signalTopics)
      .where(and(eq(signalTopics.workspaceId, workspaceId), sql`lower(${signalTopics.name}) = ${name.toLowerCase()}`, sql`${signalTopics.status} <> 'retired'`)).limit(1);
    if (dupe.length) return { ok: false as const, error: "A topic with that name exists." };
    if (input.parentId) {
      const [p] = await tx.select().from(signalTopics).where(and(eq(signalTopics.id, input.parentId), eq(signalTopics.workspaceId, workspaceId))).limit(1);
      if (!p || p.parentId) return { ok: false as const, error: "Topics go two levels deep: pick a top-level topic." };
    }
    const [row] = await tx.insert(signalTopics).values({
      workspaceId, name, description: input.description?.trim().slice(0, 300) || null, parentId: input.parentId,
      origin: "human", status: "active", centroid: input.centroid, centroidN: input.centroid ? 1 : 0,
    }).returning({ id: signalTopics.id });
    const version = await bumpTaxonomy(tx, workspaceId, `Added "${name}"`, by);
    return { ok: true as const, version, id: row!.id };
  });
}
