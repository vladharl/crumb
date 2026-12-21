import { desc, eq } from "drizzle-orm";
import { db, signalSources } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { integrationsAllowed } from "@/lib/entitlements";
import { IntegrationsView, type IntegrationsSearch } from "../integrations/IntegrationsView";
import { SourcesPanel } from "../signals/SourcesPanel";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sources · Settings" };

// Every way feedback reaches Crumb, on one page: the widget and SDKs, chat
// and support tools, and app stores and public posts.
export default async function SourcesPage({ searchParams }: { searchParams: IntegrationsSearch }) {
  const { workspace, user } = await getActiveSession();
  const rows = await db.select().from(signalSources).where(eq(signalSources.workspaceId, workspace.id)).orderBy(desc(signalSources.createdAt));
  return (
    <>
      <IntegrationsView searchParams={searchParams} view="sources" />
      <section id="reviews" className="int-group" aria-labelledby="g-reviews">
        <h2 id="g-reviews" className="int-group-title">Reviews and posts</h2>
        <SourcesPanel
          canEdit={user.role === "admin" && !isDemo(workspace)}
          allowed={integrationsAllowed(workspace)}
          sources={rows.map((r) => ({
            id: r.id, kind: r.kind, name: r.name, config: r.config as Record<string, string>, status: r.status, error: r.error,
            failures: r.failures, lastSyncedAt: r.lastSyncedAt?.toISOString() ?? null,
          }))}
        />
      </section>
    </>
  );
}
