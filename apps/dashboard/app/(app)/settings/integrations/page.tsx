import { may } from "@/lib/permissions";
import { desc, eq } from "drizzle-orm";
import { db, signalSources } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { integrationsAllowed } from "@/lib/entitlements";
import { IntegrationsView, type IntegrationsSearch } from "./IntegrationsView";
import { SourcesPanel } from "../signals/SourcesPanel";

export const dynamic = "force-dynamic";
export const metadata = { title: "Connections · Settings" };

// Every tool Crumb works with: where feedback comes from, where work goes, and
// what tells Crumb about customers.
export default async function ConnectionsPage(props: { searchParams: Promise<IntegrationsSearch> }) {
  const searchParams = await props.searchParams;
  const { workspace, user } = await getActiveSession();
  const rows = await db.select().from(signalSources).where(eq(signalSources.workspaceId, workspace.id)).orderBy(desc(signalSources.createdAt));
  const broken = (r: (typeof rows)[number]) => r.status === "error" || r.failures > 0;
  return (
    <IntegrationsView
      searchParams={searchParams}
      reviewKinds={{ on: new Set(rows.map((r) => r.kind)), fix: new Set(rows.filter(broken).map((r) => r.kind)) }}
      reviews={
        <SourcesPanel
          canEdit={may(user, "connections.manage") && !isDemo(workspace)}
          allowed={integrationsAllowed(workspace)}
          sources={rows.map((r) => ({
            id: r.id, kind: r.kind, name: r.name, config: r.config as Record<string, string>, status: r.status, error: r.error,
            failures: r.failures, lastSyncedAt: r.lastSyncedAt?.toISOString() ?? null,
          }))}
        />
      }
    />
  );
}
