import { desc, eq } from "drizzle-orm";
import { db, signalSources } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { integrationsAllowed } from "@/lib/entitlements";
import { SourcesPanel } from "./SourcesPanel";

export const dynamic = "force-dynamic";
export const metadata = { title: "Signal sources · Settings" };

export default async function SignalSourcesPage() {
  const { workspace, user } = await getActiveSession();
  const rows = await db.select().from(signalSources).where(eq(signalSources.workspaceId, workspace.id)).orderBy(desc(signalSources.createdAt));
  return (
    <SourcesPanel
      canEdit={user.role === "admin" && !isDemo(workspace)}
      allowed={integrationsAllowed(workspace)}
      sources={rows.map(r => ({
        id: r.id, kind: r.kind, name: r.name, config: r.config as Record<string, string>, status: r.status, error: r.error,
        failures: r.failures, lastSyncedAt: r.lastSyncedAt?.toISOString() ?? null,
      }))}
    />
  );
}
