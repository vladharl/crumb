import { Suspense } from "react";
import { Ic, PageHead } from "@crumb/ui";
import { AccountsTableTile } from "./AccountsTableTile";
import { AccountsTableSkeleton } from "./AccountsTableSkeleton";
import { Reveal } from "@/components/Reveal";
import { can } from "@/lib/permissions";
import { getPerms } from "@/lib/permissions-server";

export const dynamic = "force-dynamic";
export const metadata = { title: "Accounts" };

export default async function AccountsListPage() {
  const perms = await getPerms();
  return (
    <>
      <PageHead
        crumb="Accounts"
        title="Customer accounts"
        actions={
          <>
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
