import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { db, analyticsConnections, cohorts } from "@crumb/db";
import type { AnalyticsProvider } from "./types";

export type FilterCohort = { id: string; name: string; provider: AnalyticsProvider };

// The cohorts a workspace offers as a filter: the selected ones, by name.
export async function filterCohorts(workspaceId: string): Promise<FilterCohort[]> {
  const rows = await db.select({ id: cohorts.id, name: cohorts.name, provider: analyticsConnections.provider })
    .from(cohorts)
    .innerJoin(analyticsConnections, eq(analyticsConnections.id, cohorts.connectionId))
    .where(and(eq(cohorts.workspaceId, workspaceId), eq(cohorts.selected, true)))
    .orderBy(asc(cohorts.name));
  return rows.map(r => ({ ...r, provider: r.provider as AnalyticsProvider }));
}
