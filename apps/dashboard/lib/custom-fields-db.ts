import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import { db, customFields, items, accounts, type CustomFieldEntity, type CustomValues } from "@crumb/db";
import { pruneValues, type FieldDef } from "./custom-fields";

/** A workspace's fields for one entity, in display order. */
export async function listFields(workspaceId: string, entity: CustomFieldEntity): Promise<FieldDef[]> {
  return db
    .select({ id: customFields.id, label: customFields.label, type: customFields.type, options: customFields.options })
    .from(customFields)
    .where(and(eq(customFields.workspaceId, workspaceId), eq(customFields.entity, entity)))
    .orderBy(asc(customFields.position), asc(customFields.createdAt));
}

/**
 * After a field's choices shrink or a field is deleted, drop the values that
 * no longer fit, on every row of the entity that holds the field.
 */
export async function pruneStoredValues(workspaceId: string, entity: CustomFieldEntity, fieldId: string) {
  const fields = await listFields(workspaceId, entity);
  const table = entity === "item" ? items : accounts;
  const rows = await db
    .select({ id: table.id, customValues: table.customValues })
    .from(table)
    .where(and(eq(table.workspaceId, workspaceId), sql`${table.customValues} ? ${fieldId}`));
  for (const r of rows) {
    const next = pruneValues(fields, r.customValues as CustomValues);
    if (next !== r.customValues) await db.update(table).set({ customValues: next }).where(eq(table.id, r.id));
  }
}
