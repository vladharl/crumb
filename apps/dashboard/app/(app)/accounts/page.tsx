import { Suspense } from "react";
import { Ic, PageHead } from "@crumb/ui";
import { AccountsTableTile } from "./AccountsTableTile";
import { AccountsTableSkeleton } from "./AccountsTableSkeleton";
import { Reveal } from "@/components/Reveal";
import { can } from "@/lib/permissions";
import { getPerms } from "@/lib/permissions-server";
import { getActiveSession } from "@/lib/server";
import { hasFeature } from "@/lib/entitlements";
import { db, accounts } from "@crumb/db";
import { eq, sql } from "drizzle-orm";
import { ArrSourceMenu } from "./ArrSourceMenu";
import { AccountsView, type AccountsViewKey } from "./AccountsView";

export const dynamic = "force-dynamic";
export const metadata = { title: "Customers" };

export default async function AccountsListPage(props: { searchParams?: Promise<{ view?: string }> }) {
  const searchParams = await props.searchParams;
  const perms = await getPerms();
  const { workspace } = await getActiveSession();
  // Offered until any account has ARR: after that, the sources live in Settings.
  const [arr] = await db
    .select({
      n: sql<number>`COUNT(*)::int`,
      withArr: sql<number>`COUNT(*) FILTER (WHERE ${accounts.arrCents} > 0)::int`,
      nested: sql<number>`COUNT(*) FILTER (WHERE ${accounts.parentAccountId} IS NOT NULL)::int`,
      renews: sql<number>`COUNT(*) FILTER (WHERE ${accounts.renewalDate} IS NOT NULL)::int`,
    })
    .from(accounts)
    .where(eq(accounts.workspaceId, workspace.id));
  const offerArr = can(perms, "accounts.import") && can(perms, "arr.view") && (arr?.n ?? 0) > 0 && (arr?.withArr ?? 0) === 0;
  // Only the orders that have something to order by.
  const views: AccountsViewKey[] = ["flat"];
  if ((arr?.renews ?? 0) > 0) views.push("renews");
  if (hasFeature(workspace, "ai")) views.push("risk");
  if ((arr?.nested ?? 0) > 0) views.push("tree");
  const view = views.find(v => v === searchParams?.view) ?? "flat";
  return (
    <>
      <PageHead
                title="Customers"
        actions={
          <>
            {views.length > 1 && (arr?.n ?? 0) > 1 && <AccountsView view={view} only={views} arrHidden={!can(perms, "arr.view")} />}
            {offerArr && <ArrSourceMenu />}
            {/* Links styled as buttons: a <button> inside <a> is invalid HTML. */}
            {can(perms, "accounts.import") && <a href="/accounts/import" className="btn" style={{ textDecoration: "none" }}><Ic.doc style={{ width: 12, height: 12 }} />Import data</a>}
            {can(perms, "data.export") && <a href="/settings/account-mapping/export" className="btn" style={{ textDecoration: "none" }}><Ic.doc style={{ width: 12, height: 12 }} />Export</a>}
            <a href="/settings/account-mapping" className="btn primary" style={{ textDecoration: "none" }}><Ic.plus style={{ width: 12, height: 12 }} />Add customer</a>
          </>
        }
      />
      <Suspense fallback={<AccountsTableSkeleton />}>
        <Reveal><AccountsTableTile view={view} /></Reveal>
      </Suspense>
    </>
  );
}
