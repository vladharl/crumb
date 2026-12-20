import { Suspense } from "react";
import { Ic, PageHead } from "@crumb/ui";
import { AccountsTableTile } from "./AccountsTableTile";
import { AccountsTableSkeleton } from "./AccountsTableSkeleton";
import { Reveal } from "@/components/Reveal";
import { can } from "@/lib/permissions";
import { getPerms } from "@/lib/permissions-server";
import { getActiveSession } from "@/lib/server";
import { db, accounts } from "@crumb/db";
import { eq, sql } from "drizzle-orm";
import { ArrSourceMenu } from "./ArrSourceMenu";

export const dynamic = "force-dynamic";
export const metadata = { title: "Accounts" };

export default async function AccountsListPage() {
  const perms = await getPerms();
  const { workspace } = await getActiveSession();
  // Offered until any account has ARR: after that, the sources live in Settings.
  const [arr] = await db
    .select({ n: sql<number>`COUNT(*)::int`, withArr: sql<number>`COUNT(*) FILTER (WHERE ${accounts.arrCents} > 0)::int` })
    .from(accounts)
    .where(eq(accounts.workspaceId, workspace.id));
  const offerArr = can(perms, "accounts.import") && can(perms, "arr.view") && (arr?.n ?? 0) > 0 && (arr?.withArr ?? 0) === 0;
  return (
    <>
      <PageHead
        crumb="Accounts"
        title="Customer accounts"
        actions={
          <>
            {offerArr && <ArrSourceMenu />}
            {/* Links styled as buttons: a <button> inside <a> is invalid HTML. */}
            {can(perms, "accounts.import") && <a href="/accounts/import" className="btn" style={{ textDecoration: "none" }}><Ic.doc style={{ width: 12, height: 12 }} />Import data</a>}
            {can(perms, "data.export") && <a href="/settings/account-mapping/export" className="btn" style={{ textDecoration: "none" }}><Ic.doc style={{ width: 12, height: 12 }} />Export</a>}
            <a href="/settings/account-mapping" className="btn primary" style={{ textDecoration: "none" }}><Ic.plus style={{ width: 12, height: 12 }} />Add account</a>
          </>
        }
      />
      <Suspense fallback={<AccountsTableSkeleton />}>
        <Reveal><AccountsTableTile /></Reveal>
      </Suspense>
    </>
  );
}
