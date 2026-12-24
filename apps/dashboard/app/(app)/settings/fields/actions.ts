"use server";

import { may } from "@/lib/permissions";
import { revalidatePath } from "next/cache";
import { and, asc, eq, sql } from "drizzle-orm";
import { db, customFields, items, accounts, type CustomFieldEntity } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import {
  cleanOptions, hasOptions, isEntity, isFieldType, MAX_FIELDS_PER_ENTITY, MAX_LABEL,
} from "@/lib/custom-fields";
import { pruneStoredValues } from "@/lib/custom-fields-db";
import { auditAs } from "@/lib/audit-server";

export type Result = { ok: true } | { ok: false; error: string };

async function admin() {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "settings.manage")) throw Object.assign(new Error("forbidden"), { code: "forbidden" });
  return Object.assign(workspace, { me: user });
}

function done() {
  revalidatePath("/settings/fields");
  revalidatePath("/inbox");
  revalidatePath("/accounts");
}

const cleanLabel = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_LABEL);

async function loadField(workspaceId: string, id: string) {
  const [f] = await db.select().from(customFields)
    .where(and(eq(customFields.workspaceId, workspaceId), eq(customFields.id, id))).limit(1);
  return f ?? null;
}

export async function createField(input: { entity: string; label: string; type: string; options: string[] }): Promise<Result> {
  let workspace;
  try { workspace = await admin(); } catch { return { ok: false, error: "Your role can't change fields." }; }
  if (!isEntity(input.entity) || !isFieldType(input.type)) return { ok: false, error: "Pick where the field goes and its type." };
  const label = cleanLabel(input.label);
  if (!label) return { ok: false, error: "Give the field a name." };
  const options = hasOptions(input.type) ? cleanOptions(input.options ?? []) : [];
  if (hasOptions(input.type) && !options.length) return { ok: false, error: "Add at least one choice." };
  const existing = await db.select({ label: customFields.label, position: customFields.position }).from(customFields)
    .where(and(eq(customFields.workspaceId, workspace.id), eq(customFields.entity, input.entity)));
  if (existing.length >= MAX_FIELDS_PER_ENTITY) return { ok: false, error: `Up to ${MAX_FIELDS_PER_ENTITY} fields each.` };
  if (existing.some((e) => e.label.toLowerCase() === label.toLowerCase())) return { ok: false, error: "A field with that name already exists." };
  const position = existing.reduce((m, e) => Math.max(m, e.position + 1), 0);
  const [made] = await db.insert(customFields).values({ workspaceId: workspace.id, entity: input.entity, label, type: input.type, options, position }).returning({ id: customFields.id });
  await auditAs(workspace.id, workspace.me, { action: "field.created", target: { type: "field", id: made!.id, label }, meta: { entity: input.entity, type: input.type, options } });
  done();
  return { ok: true };
}

export async function updateField(id: string, input: { label: string; options: string[] }): Promise<Result> {
  let workspace;
  try { workspace = await admin(); } catch { return { ok: false, error: "Your role can't change fields." }; }
  const f = await loadField(workspace.id, id);
  if (!f) return { ok: false, error: "That field is gone." };
  const label = cleanLabel(input.label);
  if (!label) return { ok: false, error: "Give the field a name." };
  const clash = await db.select({ id: customFields.id }).from(customFields)
    .where(and(eq(customFields.workspaceId, workspace.id), eq(customFields.entity, f.entity), sql`lower(${customFields.label}) = ${label.toLowerCase()}`));
  if (clash.some((c) => c.id !== id)) return { ok: false, error: "A field with that name already exists." };
  const options = hasOptions(f.type) ? cleanOptions(input.options ?? []) : [];
  if (hasOptions(f.type) && !options.length) return { ok: false, error: "Keep at least one choice." };
  await db.update(customFields).set({ label, options }).where(eq(customFields.id, id));
  // A removed choice drops out of the rows that held it.
  if (hasOptions(f.type) && f.options.some((o) => !options.includes(o))) await pruneStoredValues(workspace.id, f.entity, id);
  await auditAs(workspace.id, workspace.me, { action: "field.updated", target: { type: "field", id, label }, meta: { from: { label: f.label, options: f.options }, to: { label, options } } });
  done();
  return { ok: true };
}

export async function deleteField(id: string): Promise<Result> {
  let workspace;
  try { workspace = await admin(); } catch { return { ok: false, error: "Your role can't change fields." }; }
  const f = await loadField(workspace.id, id);
  if (!f) return { ok: true };
  const table = f.entity === "item" ? items : accounts;
  await db.transaction(async (tx) => {
    await tx.delete(customFields).where(eq(customFields.id, id));
    await tx.update(table).set({ customValues: sql`${table.customValues} - ${id}::text` })
      .where(and(eq(table.workspaceId, workspace.id), sql`${table.customValues} ? ${id}`));
  });
  await auditAs(workspace.id, workspace.me, { action: "field.deleted", target: { type: "field", id, label: f.label }, meta: { entity: f.entity, type: f.type } });
  done();
  return { ok: true };
}

/** Move a field one place up or down among its entity's fields. */
export async function moveField(id: string, dir: -1 | 1): Promise<Result> {
  let workspace;
  try { workspace = await admin(); } catch { return { ok: false, error: "Your role can't change fields." }; }
  const f = await loadField(workspace.id, id);
  if (!f) return { ok: false, error: "That field is gone." };
  const list = await db.select({ id: customFields.id }).from(customFields)
    .where(and(eq(customFields.workspaceId, workspace.id), eq(customFields.entity, f.entity as CustomFieldEntity)))
    .orderBy(asc(customFields.position), asc(customFields.createdAt));
  const i = list.findIndex((r) => r.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return { ok: true };
  const order = list.map((r) => r.id);
  [order[i], order[j]] = [order[j]!, order[i]!];
  await db.transaction(async (tx) => {
    for (const [pos, fid] of order.entries()) await tx.update(customFields).set({ position: pos }).where(eq(customFields.id, fid));
  });
  done();
  return { ok: true };
}
