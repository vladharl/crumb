// Two-way Salesforce settings (workspaces.crm_sync) with their defaults.
// Client-safe: no server imports.
import type { CrmSyncConfig } from "@crumb/db";

export type ResolvedCrmSync = {
  writeBack: boolean;
  renewalField: string | null;
  fieldMap: Record<string, string>;
  contactLanguageField: string | null;
};

const API_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;

// Write-back is on by default: it only writes once the org has the Crumb
// package's Crumb_Request__c object, which an admin installs on purpose.
export function resolveCrmSync(c: CrmSyncConfig | null | undefined): ResolvedCrmSync {
  const fieldMap: Record<string, string> = {};
  for (const [id, name] of Object.entries(c?.fieldMap ?? {})) {
    if (typeof name === "string" && API_NAME.test(name)) fieldMap[id] = name;
  }
  const renewal = c?.renewalField;
  const lang = c?.contactLanguageField;
  return {
    writeBack: c?.writeBack ?? true,
    renewalField: typeof renewal === "string" && API_NAME.test(renewal) ? renewal : null,
    fieldMap,
    contactLanguageField: typeof lang === "string" && API_NAME.test(lang) ? lang : null,
  };
}

// Folds Salesforce's closed flags into the three kinds pipeline sums use.
export function stageKind(isClosed: unknown, isWon: unknown): "open" | "won" | "lost" {
  if (isClosed !== true) return "open";
  return isWon === true ? "won" : "lost";
}

// Salesforce's stock Type picklist has "Existing Customer - Upgrade",
// "Existing Customer - Replacement", "Existing Customer - Downgrade" and
// "New Customer"; most orgs add "Renewal". Only a type that says renewal counts.
export const isRenewalType = (type: unknown) => typeof type === "string" && /renewal/i.test(type);
