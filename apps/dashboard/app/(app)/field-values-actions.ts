"use server";

import { may } from "@/lib/permissions";
import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { db, customFields, items, accounts, type CustomValues } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { coerceValue, withValue } from "@/lib/custom-fields";

export type SetValueResult = { ok: true } | { ok: false; error: string };

const canEdit = (user: Parameters<typeof may>[0]) => may(user, "requests.edit");

/**
 * Set or clear one custom field on a request (target = its short id) or an
 * account (target = its id). An empty value clears the field.
 */
export async function setCustomValue(
  entity: "item" | "account",
  target: string,
  fieldId: string,
  value: unknown,
): Promise<SetValueResult> {
  const { workspace, user } = await getActiveSession();
  if (!canEdit(user)) return { ok: false, error: "forbidden" };
  const [field] = await db.select().from(customFields)
    .where(and(eq(customFields.workspaceId, workspace.id), eq(customFields.id, fieldId), eq(customFields.entity, entity))).limit(1);
  if (!field) return { ok: false, error: "not_found" };
  let v;
  try { v = coerceValue(field, value); } catch { return { ok: false, error: "bad_value" }; }

  if (entity === "item") {
    const [row] = await db.select({ id: items.id, customValues: items.customValues }).from(items)
      .where(and(eq(items.workspaceId, workspace.id), eq(items.shortId, target))).limit(1);
    if (!row) return { ok: false, error: "not_found" };
    await db.update(items).set({ customValues: withValue(row.customValues as CustomValues, fieldId, v), updatedAt: new Date() })
      .where(eq(items.id, row.id));
    revalidatePath(`/thread/${target}`);
    revalidatePath("/inbox");
  } else {
    const [row] = await db.select({ id: accounts.id, customValues: accounts.customValues }).from(accounts)
      .where(and(eq(accounts.workspaceId, workspace.id), eq(accounts.id, target))).limit(1);
    if (!row) return { ok: false, error: "not_found" };
    await db.update(accounts).set({ customValues: withValue(row.customValues as CustomValues, fieldId, v) })
      .where(eq(accounts.id, row.id));
    revalidatePath(`/accounts/${target}`);
    revalidatePath("/inbox");
  }
  return { ok: true };
}
