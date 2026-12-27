"use server";

import { may } from "@/lib/permissions";
import { routeItem } from "@/lib/routing-db";
import { settleItem } from "@/lib/flow/run";
import { revalidatePath } from "next/cache";
import { and, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { db, items, productAreas, workspaceUsers } from "@crumb/db";
import { aiSourceFilter } from "@/lib/privacy/policy";
import { CLOSED_STATUSES } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { withAiBudget } from "@/lib/ai/run";
import { placeRequests, productMapAiConfigured, scanRepoMap } from "@/lib/ai/product-map";
import { githubAccess } from "@/lib/integrations/github-scope";
import { getRepoContext, getRepoFileList, listInstallationRepos } from "@/lib/integrations/github";
import { condenseTree } from "@/lib/product-map-repo";
import { cleanName, type DraftTheme } from "@/lib/product-map-parse";
import { log } from "@/lib/log";

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const MAX_NODES = 400;
/** Themes are depth 0, areas 1, sub-areas 2. */
const MAX_DEPTH = 2;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const canEdit = (user: Parameters<typeof may>[0]) => may(user, "roadmap.edit");

async function editor() {
  const { workspace, user } = await getActiveSession();
  if (!canEdit(user)) throw Object.assign(new Error("forbidden"), { code: "forbidden" });
  return workspace;
}

function done() {
  revalidatePath("/areas");
  revalidatePath("/areas/edit");
}

// ─── The editor saves the whole map ───────────────────────────
// The client holds the map and sends all of it after each edit (debounced).
// Ids are made in the browser, so a node keeps its id from the first keystroke.
import type { MapNodeInput } from "@/lib/map-outline";
export type { MapNodeInput };

// `known`: the areas the editor had on screen. An area it never saw, added in
// another tab or by a teammate since, is left alone. Without it, what isn't in
// `nodes` goes.
export async function saveProductMap(nodes: MapNodeInput[], known?: string[]): Promise<Result> {
  let workspace;
  try { workspace = await editor(); } catch { return { ok: false, error: "forbidden" }; }
  if (!Array.isArray(nodes) || nodes.length > MAX_NODES) return { ok: false, error: "too_many" };
  const ids = new Set(nodes.map((n) => n.id));
  const seen = Array.isArray(known) ? new Set(known) : null;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  // Depth by walking up: 0 theme, 1 area, 2 sub-area. A cycle or a fourth level is refused.
  const depth = new Map<string, number>();
  for (const n of nodes) {
    if (!UUID.test(n.id) || (n.parentId && !UUID.test(n.parentId))) return { ok: false, error: "bad_id" };
    if (n.parentId && !ids.has(n.parentId)) return { ok: false, error: "bad_parent" };
    let d = 0;
    for (let p = n.parentId; p; p = byId.get(p)?.parentId ?? null) if (++d > MAX_DEPTH) return { ok: false, error: "too_deep" };
    depth.set(n.id, d);
  }
  const clean = nodes.map((n) => ({ ...n, name: cleanName(n.name) || "Untitled" }));

  await db.transaction(async (tx) => {
    const existing = await tx.select({ id: productAreas.id }).from(productAreas).where(eq(productAreas.workspaceId, workspace.id));
    const gone = existing.map((e) => e.id).filter((id) => !ids.has(id) && (!seen || seen.has(id)));
    if (gone.length) await tx.delete(productAreas).where(and(eq(productAreas.workspaceId, workspace.id), inArray(productAreas.id, gone)));
    // Top down, so a node's parent exists when it is written.
    const ordered = [...clean].sort((a, b) => depth.get(a.id)! - depth.get(b.id)!);
    for (const n of ordered) {
      await tx.insert(productAreas)
        .values({ id: n.id, workspaceId: workspace.id, parentId: n.parentId, name: n.name, position: n.position })
        .onConflictDoUpdate({
          target: productAreas.id,
          set: { parentId: n.parentId, name: n.name, position: n.position, updatedAt: new Date() },
          setWhere: eq(productAreas.workspaceId, workspace.id),
        });
    }
  });
  done();
  return { ok: true };
}

// ─── Import a draft (pasted or scanned) ───────────────────────
export async function importProductMap(themes: DraftTheme[], mode: "replace" | "merge", source: "import" | "scan"): Promise<Result<{ placed: number }>> {
  let workspace;
  try { workspace = await editor(); } catch { return { ok: false, error: "forbidden" }; }
  const draft = (Array.isArray(themes) ? themes : [])
    .map((t) => ({
      name: cleanName(t.name),
      areas: (t.areas ?? []).map((a) => ({
        name: cleanName(a.name), evidence: a.evidence?.slice(0, 3),
        subs: (a.subs ?? []).map((x) => ({ name: cleanName(x.name), evidence: x.evidence?.slice(0, 3) })).filter((x) => x.name),
      })).filter((a) => a.name),
    }))
    .filter((t) => t.name);
  if (!draft.length) return { ok: false, error: "empty" };
  if (draft.reduce((n, t) => n + 1 + t.areas.reduce((m, a) => m + 1 + a.subs.length, 0), 0) > MAX_NODES) return { ok: false, error: "too_many" };

  await db.transaction(async (tx) => {
    if (mode === "replace") await tx.delete(productAreas).where(eq(productAreas.workspaceId, workspace.id));
    const current = mode === "merge"
      ? await tx.select().from(productAreas).where(eq(productAreas.workspaceId, workspace.id))
      : [];
    let pos = current.length;
    for (const t of draft) {
      let theme = current.find((c) => !c.parentId && c.name.toLowerCase() === t.name.toLowerCase());
      if (!theme) {
        [theme] = await tx.insert(productAreas).values({ workspaceId: workspace.id, name: t.name, position: pos++, source }).returning();
      }
      for (const a of t.areas) {
        let area = current.find((c) => c.parentId === theme!.id && c.name.toLowerCase() === a.name.toLowerCase());
        if (!area) {
          [area] = await tx.insert(productAreas).values({ workspaceId: workspace.id, parentId: theme!.id, name: a.name, position: pos++, source, evidence: a.evidence?.length ? a.evidence : null }).returning();
        }
        for (const x of a.subs) {
          if (current.some((c) => c.parentId === area!.id && c.name.toLowerCase() === x.name.toLowerCase())) continue;
          await tx.insert(productAreas).values({ workspaceId: workspace.id, parentId: area!.id, name: x.name, position: pos++, source, evidence: x.evidence?.length ? x.evidence : null });
        }
      }
    }
  });
  // Placing is a bonus on import: the map saves whatever the AI says.
  const run = await placeOpenRequests(workspace);
  done();
  return { ok: true, placed: run.ok ? run.placed : 0 };
}

// ─── Crumb AI: scan a connected GitHub repo ───────────────────
export async function scanRepoForMap(repo: string): Promise<Result<{ themes: DraftTheme[]; warnings: string[]; files: number }>> {
  let workspace;
  try { workspace = await editor(); } catch { return { ok: false, error: "forbidden" }; }
  if (!productMapAiConfigured()) return { ok: false, error: "ai_off" };
  const install = githubAccess(workspace);
  if (!install) return { ok: false, error: "no_github" };
  const repos = await listInstallationRepos(install).catch(() => []);
  if (!repos.some((r) => r.fullName === repo)) return { ok: false, error: "bad_repo" };

  const [tree, ctx] = await Promise.all([
    getRepoFileList(install, repo).catch(() => null),
    getRepoContext(install, repo).catch(() => null),
  ]);
  if (!tree) return { ok: false, error: "repo_unreadable" };
  const { listing, kept } = condenseTree(tree.paths);
  const run = await withAiBudget(workspace, () => scanRepoMap({ repo, productName: workspace.name, readme: ctx?.readme ?? null, listing }));
  if (!run.ok) return { ok: false, error: run.error };
  if (!run.value || !run.value.themes.length) return { ok: false, error: "no_result" };
  const warnings = [...run.value.warnings];
  if (tree.truncated) warnings.push("The repository is very large, so the scan saw part of it.");
  log.info("product map scanned", { scope: "crumb/areas", repo, files: kept, themes: run.value.themes.length });
  return { ok: true, themes: run.value.themes, warnings, files: kept };
}

export async function listScanRepos(): Promise<Result<{ repos: string[]; defaultRepo: string | null; ai: boolean }>> {
  let workspace;
  try { workspace = await editor(); } catch { return { ok: false, error: "forbidden" }; }
  const ai = productMapAiConfigured();
  const install = githubAccess(workspace);
  if (!install) return { ok: true, repos: [], defaultRepo: null, ai };
  const repos = await listInstallationRepos(install).catch(() => []);
  return { ok: true, repos: repos.map((r) => r.fullName), defaultRepo: workspace.githubDefaultRepo, ai };
}

// ─── Put requests on the map ──────────────────────────────────
const PLACE_BATCH = 40;

/**
 * Crumb AI places open requests that aren't on the map yet. `tried` is how
 * many it sent to the model, so the page can tell "no area fits" (tried > 0,
 * placed 0) from "nothing to place". A refused budget or a failed model call
 * is an error, never "no matches".
 */
async function placeOpenRequests(workspace: Awaited<ReturnType<typeof editor>>): Promise<Result<{ placed: number; tried: number }>> {
  if (!productMapAiConfigured()) return { ok: false, error: "ai_off" };
  const nodes = await db.select().from(productAreas).where(eq(productAreas.workspaceId, workspace.id));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  // Every area and sub-area, by its full path ("Theme / Area / Sub-area").
  const pathOf = (n: typeof nodes[number]): string => {
    const parts = [n.name];
    for (let p = byId.get(n.parentId ?? ""), k = 0; p && k < MAX_DEPTH; p = byId.get(p.parentId ?? ""), k++) parts.unshift(p.name);
    return parts.join(" / ");
  };
  const targets = nodes.filter((n) => n.parentId).map((n) => ({ id: n.id, path: pathOf(n) }));
  if (!targets.length) return { ok: false, error: "no_areas" };
  const open = await db.select({ id: items.id, title: items.title, summary: items.aiSummary }).from(items)
    .where(and(eq(items.workspaceId, workspace.id), isNull(items.productAreaId), isNull(items.mergedIntoId), notInArray(items.status, [...CLOSED_STATUSES]), aiSourceFilter(workspace.aiOffSources)))
    .orderBy(sql`${items.createdAt} desc`).limit(PLACE_BATCH);
  if (!open.length) return { ok: true, placed: 0, tried: 0 };
  const run = await withAiBudget(workspace, () => placeRequests(open, targets));
  if (!run.ok) return { ok: false, error: run.error };
  if (!run.value) {
    log.error("product map placement got no answer", { scope: "crumb/areas", requests: open.length });
    return { ok: false, error: "ai_failed" };
  }
  for (const [itemId, areaId] of run.value) {
    await db.update(items).set({ productAreaId: areaId, productAreaSource: "ai" })
      .where(and(eq(items.id, itemId), eq(items.workspaceId, workspace.id), isNull(items.productAreaId)));
    await settleItem(workspace.id, itemId, { placed: await routeItem(workspace.id, itemId) });
  }
  log.info("product map placed requests", { scope: "crumb/areas", requests: open.length, placed: run.value.size });
  return { ok: true, placed: run.value.size, tried: open.length };
}

export async function placeRequestsWithAi(): Promise<Result<{ placed: number; tried: number }>> {
  let workspace;
  try { workspace = await editor(); } catch { return { ok: false, error: "forbidden" }; }
  const r = await placeOpenRequests(workspace);
  if (r.ok && r.placed) done();
  return r;
}

/** Manual placement from the request's thread. null takes it off the map. */
export async function setItemArea(itemShortId: string, areaId: string | null): Promise<Result> {
  let workspace;
  try { workspace = await editor(); } catch { return { ok: false, error: "forbidden" }; }
  if (areaId) {
    const [row] = await db.select({ id: productAreas.id }).from(productAreas)
      .where(and(eq(productAreas.workspaceId, workspace.id), eq(productAreas.id, areaId))).limit(1);
    if (!row) return { ok: false, error: "bad_area" };
  }
  const r = await db.update(items).set({ productAreaId: areaId, productAreaSource: areaId ? "human" : null })
    .where(and(eq(items.workspaceId, workspace.id), eq(items.shortId, itemShortId))).returning({ id: items.id });
  if (!r.length) return { ok: false, error: "not_found" };
  // An area rule can route it now (only when it isn't in a queue yet).
  if (areaId) await settleItem(workspace.id, r[0].id, { placed: await routeItem(workspace.id, r[0].id) });
  revalidatePath(`/thread/${itemShortId}`);
  done();
  return { ok: true };
}

/** Who owns a theme or area. null clears it. Admins and PMs. */
export async function setAreaOwner(areaId: string, ownerId: string | null): Promise<Result> {
  let workspace;
  try { workspace = await editor(); } catch { return { ok: false, error: "forbidden" }; }
  if (!UUID.test(areaId) || (ownerId && !UUID.test(ownerId))) return { ok: false, error: "bad_id" };
  if (ownerId) {
    const [m] = await db.select({ id: workspaceUsers.id }).from(workspaceUsers)
      .where(and(eq(workspaceUsers.workspaceId, workspace.id), eq(workspaceUsers.id, ownerId))).limit(1);
    if (!m) return { ok: false, error: "bad_owner" };
  }
  const r = await db.update(productAreas).set({ ownerWorkspaceUserId: ownerId, updatedAt: new Date() })
    .where(and(eq(productAreas.workspaceId, workspace.id), eq(productAreas.id, areaId))).returning({ id: productAreas.id });
  if (!r.length) return { ok: false, error: "not_found" };
  done();
  return { ok: true };
}
