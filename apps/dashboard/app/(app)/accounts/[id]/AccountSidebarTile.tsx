import { getActiveSession } from "@/lib/server";
import { PeopleCard } from "./PeopleCard";
import { AccountHierarchyCard } from "./AccountHierarchyCard";
import { loadHierarchy, loadRequesters } from "./load";
import { getPerms } from "@/lib/permissions-server";
import { can, may } from "@/lib/permissions";
import { maskArrDeep } from "@/lib/arr-mask";

export async function AccountSidebarTile({ accountId }: { accountId: string }) {
  const { workspace, user } = await getActiveSession();
  const hideArr = !can(await getPerms(), "arr.view");
  const [requesters, rawHierarchy] = await Promise.all([
    loadRequesters(workspace.id, accountId),
    loadHierarchy(workspace.id, accountId, hideArr),
  ]);
  const hierarchy = rawHierarchy && hideArr ? maskArrDeep(rawHierarchy) : rawHierarchy;

  return (
    <div className="col gap-4">
      {hierarchy && <AccountHierarchyCard accountId={accountId} data={hierarchy} canEdit={may(user, "customers.edit")} />}
      <PeopleCard people={requesters} canUnblock={may(user, "settings.manage")} canEdit={may(user, "customers.edit")} />
    </div>
  );
}
