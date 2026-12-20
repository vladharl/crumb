import "server-only";
import { and, desc, eq, isNull, or } from "drizzle-orm";
import { db, insightViews, workspaceUsers } from "@crumb/db";

const strip = (q: string) => {
  const p = new URLSearchParams(q);
  for (const k of ["t", "from", "to", "v", "split", "cmp", "seg"]) p.delete(k);
  return p.toString();
};

/** What the dashboard editor needs: filter choices (saved views) and members to email. */
export async function editorOptions(workspaceId: string, me: string) {
  const [views, people] = await Promise.all([
    db.select().from(insightViews)
      .where(and(eq(insightViews.workspaceId, workspaceId), or(eq(insightViews.workspaceUserId, me), eq(insightViews.shared, true))))
      .orderBy(desc(insightViews.shared), insightViews.name),
    db.select({ id: workspaceUsers.id, name: workspaceUsers.name, email: workspaceUsers.email }).from(workspaceUsers)
      .where(and(eq(workspaceUsers.workspaceId, workspaceId), isNull(workspaceUsers.deactivatedAt)))
      .orderBy(workspaceUsers.name),
  ]);
  const filters = [{ value: "", label: "All requests" }];
  for (const v of views) {
    const q = strip(v.query);
    if (!filters.some(f => f.value === q)) filters.push({ value: q, label: `Saved view: ${v.name}` });
  }
  return { filters, members: people.map(p => ({ value: p.id, label: p.name || p.email })) };
}
