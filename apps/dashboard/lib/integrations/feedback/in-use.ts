import "server-only";
import { and, eq } from "drizzle-orm";
import { db, inboundCaptures, integrationConnections, items } from "@crumb/db";
import type { FeedbackProvider } from "./types";
import { listConnections } from "./connections";
import { NOT_OFFERED } from "./offered";

/** Providers no longer offered that this workspace has connected or has records from. */
export async function notOfferedInUse(workspaceId: string): Promise<string[]> {
  const used = await Promise.all([...NOT_OFFERED].map(async (provider) => {
    const [conn, item, capture] = await Promise.all([
      db.select({ id: integrationConnections.id }).from(integrationConnections)
        .where(and(eq(integrationConnections.workspaceId, workspaceId), eq(integrationConnections.provider, provider as FeedbackProvider))).limit(1),
      db.select({ id: items.id }).from(items)
        .where(and(eq(items.workspaceId, workspaceId), eq(items.source, provider))).limit(1),
      db.select({ id: inboundCaptures.id }).from(inboundCaptures)
        .where(and(eq(inboundCaptures.workspaceId, workspaceId), eq(inboundCaptures.source, provider))).limit(1),
    ]);
    return conn.length || item.length || capture.length ? provider : null;
  }));
  return used.filter((p) => p !== null);
}

/**
 * May this workspace save a connection to the provider? One that isn't offered
 * takes no new connection. An existing one can still be updated, so a changed
 * credential doesn't end it.
 */
export async function takesConnection(workspaceId: string, provider: FeedbackProvider): Promise<boolean> {
  return !NOT_OFFERED.has(provider) || (await listConnections(workspaceId)).some((c) => c.provider === provider);
}
