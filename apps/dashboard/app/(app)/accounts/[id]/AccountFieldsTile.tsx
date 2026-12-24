import { may } from "@/lib/permissions";
import { and, eq } from "drizzle-orm";
import { db, accounts, type CustomValues } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { listFields } from "@/lib/custom-fields-db";
import { pruneValues } from "@/lib/custom-fields";
import { CustomFieldsCard } from "@/components/CustomFieldsCard";

// The workspace's account fields (segment, plan, region...) on this account.
export async function AccountFieldsTile({ accountId }: { accountId: string }) {
  const { workspace, user } = await getActiveSession();
  const [fields, [row]] = await Promise.all([
    listFields(workspace.id, "account"),
    db.select({ customValues: accounts.customValues }).from(accounts)
      .where(and(eq(accounts.workspaceId, workspace.id), eq(accounts.id, accountId))).limit(1),
  ]);
  if (!row) return null;
  const demo = isDemo(workspace);
  return (
    <CustomFieldsCard
      entity="account"
      target={accountId}
      fields={fields}
      values={pruneValues(fields, row.customValues as CustomValues)}
      canEdit={may(user, "customers.edit") && !demo}
      isAdmin={may(user, "settings.manage") && !demo}
    />
  );
}
