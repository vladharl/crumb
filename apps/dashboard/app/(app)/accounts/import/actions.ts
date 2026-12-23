"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/auth";
import { auditAs } from "@/lib/audit-server";
import { can } from "@/lib/permissions";
import { permsFor } from "@/lib/permissions-db";
import { importAccountAttributes, type AttrResult } from "@/lib/account-attributes-db";

/** Preview (dryRun) or apply an attribute import. Admins and PMs only. */
export async function runAttributeImport(text: string, opts: { create: boolean; apply: boolean }): Promise<AttrResult | { ok: false; error: string }> {
  const { workspace, user } = await requireSession();
  if (user.role !== "admin" && user.role !== "pm") return { ok: false, error: "Only admins and PMs can import customer data." };
  const perms = await permsFor(user);
  if (!can(perms, "accounts.import")) return { ok: false, error: "Your role cannot import customer data." };
  const r = await importAccountAttributes(workspace.id, text, { dryRun: !opts.apply, create: opts.create, hideArr: !can(perms, "arr.view") });
  if (opts.apply && r.ok) {
    await auditAs(workspace.id, user, { action: "accounts.imported", target: { type: "accounts" }, meta: { created: r.created, updated: r.updated, failed: r.failed, via: "app" } });
    revalidatePath("/accounts");
    revalidatePath("/inbox");
  }
  return r;
}
