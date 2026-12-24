"use server";

import { may } from "@/lib/permissions";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db, workspaces, type CrmSyncConfig } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { integrationsAllowed } from "@/lib/entitlements";
import { listFields } from "@/lib/custom-fields-db";
import { sfClient } from "@/lib/integrations/crm/salesforce";
import { resolveCrmSync } from "@/lib/integrations/crm/config";
import { safeFieldName } from "@/lib/integrations/crm/types";
import { syncCrmAccounts } from "@/lib/integrations/crm/sync";
import { IntegrationAuthError } from "@/lib/integrations/revoke";
import { log } from "@/lib/log";

// Settings, Connections, Salesforce: the two-way options. Admin only.

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

async function admin() {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "connections.manage")) return { error: "admin_only" as const };
  if (!integrationsAllowed(workspace)) return { error: "plan_required" as const };
  if (!workspace.salesforceAccessToken) return { error: "salesforce_not_connected" as const };
  return { workspace };
}

export type SfField = { name: string; label: string; type: string };

// Account fields from Salesforce's describe, for the renewal date and the
// field mapping pickers.
export async function listSalesforceAccountFields(object: "Account" | "Contact" = "Account"): Promise<Result<{ fields: SfField[] }>> {
  const a = await admin();
  if ("error" in a) return { ok: false, error: a.error! };
  const client = sfClient(a.workspace);
  if (!client) return { ok: false, error: "salesforce_not_connected" };
  try {
    const d = await client.get<{ fields?: Array<{ name: string; label?: string; type?: string }> }>(`/sobjects/${object === "Contact" ? "Contact" : "Account"}/describe`);
    const fields = (d.fields ?? [])
      .filter((f) => safeFieldName(f.name) && f.type !== "address" && f.type !== "location" && f.type !== "base64")
      .map((f) => ({ name: f.name, label: f.label || f.name, type: f.type ?? "string" }))
      .sort((x, y) => x.label.localeCompare(y.label));
    return { ok: true, fields };
  } catch (err) {
    if (err instanceof IntegrationAuthError) return { ok: false, error: "salesforce_revoked" };
    log.error("salesforce describe failed", { scope: "crumb/salesforce", workspaceId: a.workspace.id, err });
    return { ok: false, error: "list_failed" };
  }
}

// Save one change to the two-way options, then sync so it shows at once.
export async function saveSalesforceSync(patch: {
  writeBack?: boolean;
  renewalField?: string | null;
  contactLanguageField?: string | null;
  map?: { fieldId: string; sfField: string | null };
}): Promise<Result> {
  const a = await admin();
  if ("error" in a) return { ok: false, error: a.error! };
  const ws = a.workspace;
  const cur = resolveCrmSync(ws.crmSync);
  const next: CrmSyncConfig = { writeBack: cur.writeBack, renewalField: cur.renewalField, fieldMap: { ...cur.fieldMap }, contactLanguageField: cur.contactLanguageField };
  if (patch.contactLanguageField !== undefined) {
    if (patch.contactLanguageField === null) next.contactLanguageField = null;
    else {
      const name = safeFieldName(patch.contactLanguageField);
      if (!name) return { ok: false, error: "invalid_field" };
      next.contactLanguageField = name;
    }
  }

  if (typeof patch.writeBack === "boolean") next.writeBack = patch.writeBack;
  if (patch.renewalField !== undefined) {
    if (patch.renewalField === null) next.renewalField = null;
    else {
      const name = safeFieldName(patch.renewalField);
      if (!name) return { ok: false, error: "invalid_field" };
      next.renewalField = name;
    }
  }
  if (patch.map) {
    const fields = await listFields(ws.id, "account");
    if (!fields.some((f) => f.id === patch.map!.fieldId)) return { ok: false, error: "not_found" };
    if (patch.map.sfField === null) delete next.fieldMap![patch.map.fieldId];
    else {
      const name = safeFieldName(patch.map.sfField);
      if (!name) return { ok: false, error: "invalid_field" };
      next.fieldMap![patch.map.fieldId] = name;
    }
  }

  const [updated] = await db.update(workspaces).set({ crmSync: next }).where(eq(workspaces.id, ws.id)).returning();
  if (updated && patch.writeBack !== false) void syncCrmAccounts(updated, "salesforce"); // never rejects
  revalidatePath("/settings", "layout");
  return { ok: true };
}
