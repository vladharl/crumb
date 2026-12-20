import Link from "next/link";
import { and, asc, eq, isNull } from "drizzle-orm";
import { db, productAreas, productLines, workspaceUsers } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { LinesPanel } from "./LinesPanel";

export const dynamic = "force-dynamic";
export const metadata = { title: "Product lines · Settings" };

export default async function ProductLinesPage() {
  const { workspace, user } = await getActiveSession();
  const [lines, themes, members] = await Promise.all([
    db.select().from(productLines).where(eq(productLines.workspaceId, workspace.id)).orderBy(asc(productLines.position), asc(productLines.name)),
    db.select({ id: productAreas.id, name: productAreas.name, line: productAreas.productLineId }).from(productAreas)
      .where(and(eq(productAreas.workspaceId, workspace.id), isNull(productAreas.parentId))).orderBy(asc(productAreas.position), asc(productAreas.name)),
    db.select({ id: workspaceUsers.id, name: workspaceUsers.name }).from(workspaceUsers)
      .where(and(eq(workspaceUsers.workspaceId, workspace.id), isNull(workspaceUsers.deactivatedAt))).orderBy(asc(workspaceUsers.name)),
  ]);
  return (
    <div className="col gap-3">
      <LinesPanel
        canEdit={user.role === "admin" && !isDemo(workspace)}
        lines={lines.map(l => ({ id: l.id, name: l.name, ownerId: l.ownerWorkspaceUserId, themeIds: themes.filter(t => t.line === l.id).map(t => t.id) }))}
        themes={themes.map(t => ({ value: t.id, label: t.name }))}
        members={members.map(m => ({ value: m.id, label: m.name }))}
      />
      {lines.length > 0 && <Link href="/insights/portfolio" className="text-sm">Open the portfolio →</Link>}
    </div>
  );
}
