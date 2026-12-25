import { may } from "@/lib/permissions";
import { getActiveSession } from "@/lib/server";
import { draftAudience, listChangelogEntries } from "@/lib/changelog";
import { replyConfigured } from "@/lib/ai/reply";
import { hasFeature } from "@/lib/entitlements";
import { ChangelogList } from "./ChangelogList";

// Server tile: load every entry (drafts + published) for the team view, and for
// each draft who publishing it would email (editors only). `only` shows one
// entry: where an assistant sends a person to publish or delete it (lib/mcp).
export async function ChangelogTile({ only }: { only?: string }) {
  const { workspace, user } = await getActiveSession();
  const canManage = may(user, "roadmap.edit");
  const entries = (await listChangelogEntries(workspace.id)).filter(e => !only || e.id === only);
  const audiences = new Map(canManage
    ? await Promise.all(entries
      .filter(e => !e.publishedAt)
      .map(async e => [e.id, await draftAudience(workspace.id, e)] as const))
    : []);
  return (
    <ChangelogList
      only={!!only}
      canManage={canManage}
      aiDraft={canManage && replyConfigured() && hasFeature(workspace, "ai")}
      entries={entries.map((e) => ({
        id: e.id,
        title: e.title,
        body: e.body,
        isPublic: e.isPublic,
        publishedAt: e.publishedAt ? e.publishedAt.toISOString() : null,
        version: e.version,
        links: e.links,
        audience: audiences.get(e.id) ?? null,
      }))}
    />
  );
}
