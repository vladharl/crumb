import { may } from "@/lib/permissions";
import { headers } from "next/headers";
import { and, asc, eq, isNull } from "drizzle-orm";
import { db, accounts, productAreas } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { originFromHeaders } from "@/lib/origin";
import { readPortal } from "@/lib/portal/config";
import { approvalQueue } from "@/lib/portal/server";
import { PortalSettings } from "./PortalSettings";

export const dynamic = "force-dynamic";
export const metadata = { title: "Ideas portal · Settings" };

export default async function PortalPage() {
  const { workspace: ws, user } = await getActiveSession();
  const [themes, queue, accountRows] = await Promise.all([
    db.select({ id: productAreas.id, name: productAreas.name }).from(productAreas)
      .where(and(eq(productAreas.workspaceId, ws.id), isNull(productAreas.parentId)))
      .orderBy(asc(productAreas.position), asc(productAreas.name)),
    approvalQueue(ws.id),
    db.select({ id: accounts.id, name: accounts.name }).from(accounts)
      .where(eq(accounts.workspaceId, ws.id)).orderBy(asc(accounts.name)).limit(2000),
  ]);
  return (
    <PortalSettings
      initial={readPortal(ws.portal)}
      pagesOn={ws.publicPagesEnabled}
      isAdmin={may(user, "settings.manage")}
      canModerate={may(user, "requests.edit")}
      url={`${originFromHeaders(await headers()) ?? ""}/${ws.slug}/ideas`}
      themes={themes}
      accounts={accountRows}
      queue={queue.map(q => ({ ...q, createdAt: q.createdAt.toISOString() }))}
    />
  );
}
