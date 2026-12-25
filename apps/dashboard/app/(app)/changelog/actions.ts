"use server";

import { may } from "@/lib/permissions";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { db, changelogEntries, initiatives, items } from "@crumb/db";
import { draftChangelog, draftReleaseNotes, replyConfigured } from "@/lib/ai/reply";
import { hasFeature } from "@/lib/entitlements";
import { cleanLinks, cleanVersion } from "@/lib/changelog-release";
import type { ChangelogLink } from "@crumb/db";
import { aiAllowedFor, aiSourceFilter } from "@/lib/privacy/policy";
import { withAiBudget } from "@/lib/ai/run";
import { getActiveSession } from "@/lib/server";
import { originFromHeaders } from "@/lib/origin";
import { publishChangelogEntry, shippedSinceLastEntry, type PublishResult } from "@/lib/changelog";
import type { VendorRole } from "@/lib/items/mutations";

const canManage = (user: Parameters<typeof may>[0]) => may(user, "roadmap.edit");

export type ChangelogActionResult = { ok: true } | { ok: false; error: string };

const TITLE_MAX = 200;
const BODY_MAX = 8000;

export async function createChangelogEntry(input: {
  title: string;
  body?: string;
  isPublic?: boolean;
  version?: string | null;
  links?: ChangelogLink[];
}): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const { workspace, user } = await getActiveSession();
  if (!canManage(user)) return { ok: false, error: "forbidden" };
  const title = input.title.trim().slice(0, TITLE_MAX);
  if (!title) return { ok: false, error: "title_required" };

  const [made] = await db.insert(changelogEntries).values({
    workspaceId: workspace.id,
    title,
    body: (input.body ?? "").trim().slice(0, BODY_MAX),
    isPublic: input.isPublic ?? true,
    version: cleanVersion(input.version),
    links: cleanLinks(input.links),
    createdByWorkspaceUserId: user.id,
  }).returning({ id: changelogEntries.id });
  revalidatePath("/changelog");
  return { ok: true, id: made!.id };
}

export async function updateChangelogEntry(
  id: string,
  patch: { title?: string; body?: string; isPublic?: boolean; version?: string | null; links?: ChangelogLink[] },
): Promise<ChangelogActionResult> {
  const { workspace, user } = await getActiveSession();
  if (!canManage(user)) return { ok: false, error: "forbidden" };

  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (patch.title !== undefined) {
    const t = patch.title.trim().slice(0, TITLE_MAX);
    if (!t) return { ok: false, error: "title_required" };
    updates.title = t;
  }
  if (patch.body !== undefined) updates.body = patch.body.trim().slice(0, BODY_MAX);
  if (patch.isPublic !== undefined) updates.isPublic = patch.isPublic;
  if (patch.version !== undefined) updates.version = cleanVersion(patch.version);
  if (patch.links !== undefined) updates.links = cleanLinks(patch.links);

  const r = await db
    .update(changelogEntries)
    .set(updates)
    .where(and(eq(changelogEntries.workspaceId, workspace.id), eq(changelogEntries.id, id)))
    .returning({ id: changelogEntries.id });
  if (r.length === 0) return { ok: false, error: "not_found" };
  revalidatePath("/changelog");
  return { ok: true };
}

// Publish. An initiative's entry is also emailed to everyone who asked or
// follows, and with markShipped its open requests move to Shipped. The result
// says who was actually reached (lib/changelog). Publishes once.
export async function publishEntry(id: string, opts: { markShipped?: boolean } = {}): Promise<PublishResult> {
  const { workspace, user } = await getActiveSession();
  if (!canManage(user)) return { ok: false, error: "forbidden" };
  const r = await publishChangelogEntry(workspace, id, {
    origin: originFromHeaders(await headers()),
    markShipped: opts.markShipped
      ? { workspaceId: workspace.id, actorWorkspaceUserId: user.id, role: user.role, perms: user.perms }
      : undefined,
  });
  if (!r.ok) return r;
  revalidatePath("/changelog");
  if (r.announced && r.marked > 0) {
    revalidatePath("/inbox");
    revalidatePath("/initiatives");
  }
  return r;
}

export async function deleteChangelogEntry(id: string): Promise<ChangelogActionResult> {
  const { workspace, user } = await getActiveSession();
  if (!canManage(user)) return { ok: false, error: "forbidden" };
  await db
    .delete(changelogEntries)
    .where(and(eq(changelogEntries.workspaceId, workspace.id), eq(changelogEntries.id, id)));
  revalidatePath("/changelog");
  return { ok: true };
}

// AI body for an initiative's draft entry, from the initiative and the titles
// of the requests linked to it. Returned for the editor; nothing is saved.
export async function draftChangelogBody(id: string): Promise<{ ok: true; body: string } | { ok: false; error: string }> {
  const { workspace, user } = await getActiveSession();
  if (!canManage(user)) return { ok: false, error: "forbidden" };
  if (!replyConfigured()) return { ok: false, error: "not_configured" };
  const [row] = await db
    .select({ initiativeId: changelogEntries.initiativeId, title: changelogEntries.title, description: initiatives.description })
    .from(changelogEntries)
    .leftJoin(initiatives, eq(initiatives.id, changelogEntries.initiativeId))
    .where(and(eq(changelogEntries.workspaceId, workspace.id), eq(changelogEntries.id, id)))
    .limit(1);
  if (!row) return { ok: false, error: "not_found" };
  const asks = row.initiativeId
    ? await db.select({ title: items.title }).from(items)
      .where(and(eq(items.workspaceId, workspace.id), eq(items.initiativeId, row.initiativeId), aiSourceFilter(workspace.aiOffSources))).limit(15)
    : [];
  const r = await withAiBudget(workspace, () =>
    draftChangelog({ title: row.title, description: row.description ?? "", requests: asks.map((a) => a.title) }));
  if (!r.ok) return { ok: false, error: r.error };
  if (!r.value) return { ok: false, error: "draft_failed" };
  return { ok: true, body: r.value.slice(0, BODY_MAX) };
}

// A draft entry covering every request moved to Shipped since the last
// published entry. With AI, the body is written release notes; without it,
// a plain list of the requests to edit. Saved as a draft, never published.
export async function draftFromShipped(): Promise<{ ok: true; count: number; id: string } | { ok: false; error: string }> {
  const { workspace, user } = await getActiveSession();
  if (!canManage(user)) return { ok: false, error: "forbidden" };
  const { since, shipped } = await shippedSinceLastEntry(workspace.id);
  if (shipped.length === 0) return { ok: false, error: "nothing_shipped" };

  const list = (rows: typeof shipped) => rows.map((s) => `- ${s.title}`).join("\n");
  let body = list(shipped);
  // A source with AI off keeps its plain lines, below what the AI wrote.
  const forAi = shipped.filter((s) => aiAllowedFor(workspace, s.source));
  if (replyConfigured() && hasFeature(workspace, "ai") && forAi.length) {
    const r = await withAiBudget(workspace, () => draftReleaseNotes({ version: null, shipped: forAi.map((s) => s.title) }));
    if (r.ok && r.value) body = [r.value, list(shipped.filter((s) => !forAi.includes(s)))].filter(Boolean).join("\n\n");
  }
  const day = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const [made] = await db.insert(changelogEntries).values({
    workspaceId: workspace.id,
    title: `What's new since ${day(since)}`,
    body: body.slice(0, BODY_MAX),
    isPublic: true,
    createdByWorkspaceUserId: user.id,
  }).returning({ id: changelogEntries.id });
  revalidatePath("/changelog");
  return { ok: true, count: shipped.length, id: made!.id };
}
