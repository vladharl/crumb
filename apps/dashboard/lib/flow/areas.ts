import "server-only";
import { eq } from "drizzle-orm";
import { db, productAreas } from "@crumb/db";
import type { Opt } from "./sentence";

const MAX_DEPTH = 8;

/** Every area with its full path, for a dropdown. */
export async function areaOptions(workspaceId: string): Promise<Opt[]> {
  const nodes = await db.select({ id: productAreas.id, name: productAreas.name, parentId: productAreas.parentId }).from(productAreas)
    .where(eq(productAreas.workspaceId, workspaceId));
  const byId = new Map(nodes.map(n => [n.id, n]));
  const path = (n: typeof nodes[number]) => {
    const parts = [n.name];
    for (let p = byId.get(n.parentId ?? ""), k = 0; p && k < MAX_DEPTH; p = byId.get(p.parentId ?? ""), k++) parts.unshift(p.name);
    return parts.join(" / ");
  };
  return nodes.map(n => ({ value: n.id, label: path(n) })).sort((a, b) => a.label.localeCompare(b.label));
}
