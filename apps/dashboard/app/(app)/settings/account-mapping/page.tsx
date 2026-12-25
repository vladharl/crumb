import { Card, CardHead, Pill } from "@crumb/ui";
import { db, accounts, accountUsers } from "@crumb/db";
import { asc, eq } from "drizzle-orm";
import { getActiveSession } from "@/lib/server";
import { can, may } from "@/lib/permissions";
import { getPerms } from "@/lib/permissions-server";
import { AccountMappingPanel, type AccountView } from "./AccountMappingPanel";

export const dynamic = "force-dynamic";
export const metadata = { title: "Customer matching · Settings" };

export default async function AccountMappingPage(props: { searchParams: Promise<{ delete?: string }> }) {
  const { delete: deleting } = await props.searchParams;
  const { workspace: ws, user } = await getActiveSession();
  const perms = await getPerms();

  const accountRows = await db
    .select({ id: accounts.id, name: accounts.name })
    .from(accounts)
    .where(eq(accounts.workspaceId, ws.id))
    .orderBy(asc(accounts.name));

  const userRows = await db
    .select({ id: accountUsers.id, accountId: accountUsers.accountId, email: accountUsers.email, name: accountUsers.name })
    .from(accountUsers)
    .where(eq(accountUsers.workspaceId, ws.id))
    .orderBy(asc(accountUsers.email));

  const usersByAccount = new Map<string, AccountView["users"]>();
  for (const u of userRows) {
    const arr = usersByAccount.get(u.accountId) ?? [];
    arr.push({ id: u.id, email: u.email, name: u.name });
    usersByAccount.set(u.accountId, arr);
  }
  const initial: AccountView[] = accountRows.map(a => ({ id: a.id, name: a.name, users: usersByAccount.get(a.id) ?? [] }));

  return (
    <Card>
      <CardHead
        title="Customer matching"
        after={<Pill>{initial.length} {initial.length === 1 ? "customer" : "customers"}</Pill>}
      />
      <div className="card-body col gap-4">
        <p className="text-sm muted" style={{ margin: 0 }}>
          CSV columns: <span className="mono">account_name,email,name</span>
        </p>
        <AccountMappingPanel key={deleting} deleting={initial.find(a => a.id === deleting)?.id} initial={initial} isManager={may(user, "customers.edit")} canImport={can(perms, "accounts.import")} canExport={can(perms, "data.export")} />
      </div>
    </Card>
  );
}
